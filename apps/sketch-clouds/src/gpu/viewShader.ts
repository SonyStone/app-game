import { MAX_CLOUDS } from './atlas';
import { sceneShader } from './sceneShader';

/**
 * Renders the camera view from the light cache by a fixed-step ray march: no random numbers, so a
 * moving camera stays clean. Each step adds the sun scattered toward the camera with the full phase
 * function (the silver lining) and the cached multiple scattering, weighted by the step's extinction.
 * Steps through empty majorant cells skip the density fetch and jump to the cell's far side. While the view
 * holds still, frames jitter the pixel and the march start and average into `accum`; while the light
 * cache refines, the average keeps only the last few frames so it follows the cache.
 */
export const viewShader = /* wgsl */ `
${sceneShader}
@group(1) @binding(0) var lightAtlas: texture_3d<f32>;
@group(1) @binding(1) var<storage, read_write> accum: array<vec4f>;

const MAX_STEPS = 1024u;
const NEAR_SUN_STEPS = 6.0;
/** How far the exact sun march reaches, in lobe radii: far enough for a lobe to shade its neighbours. */
const NEAR_SUN_REACH = 1.2;
/** Share of the cached scattered light that reaches the deepest creases. */
const CREASE_LIGHT = 0.4;
/** Scale of the cached scattered light on a lobe's shaded and sunlit sides. */
const SHADED_SIDE_LIGHT = 0.55;
const LIT_SIDE_LIGHT = 1.15;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= frame.width || id.y >= frame.height) {
    return;
  }

  let pixel = (vec2f(id.xy) + frame.jitter) / vec2f(f32(frame.width), f32(frame.height));
  let ndc = vec2f(pixel.x * 2.0 - 1.0, 1.0 - pixel.y * 2.0) * frame.tanHalfFov;
  let origin = frame.cameraPosition;
  let direction = normalize(frame.cameraForward + frame.cameraRight * ndc.x * frame.aspect + frame.cameraUp * ndc.y);
  let toGround = select(NO_HIT, -origin.y / direction.y, direction.y < 0.0);

  var spans: array<vec2f, ${MAX_CLOUDS}>;
  var first = NO_HIT;
  var last = 0.0;
  var dt = NO_HIT;
  for (var i = 0u; i < frame.cloudCount; i++) {
    var segment = span(clouds[i], origin, direction);
    segment = vec2f(max(segment.x, 0.0), min(segment.y, toGround));
    if (segment.x < segment.y) {
      first = min(first, segment.x);
      last = max(last, segment.y);
      dt = min(dt, clouds[i].step);
    } else {
      segment = vec2f(NO_HIT, -1.0);
    }
    spans[i] = segment;
  }
  // At most a quarter of optical depth per step at full density, so dense edges do not slice.
  dt = min(dt, 0.25 / frame.sigma);

  // Interleaved gradient noise spreads march starts over the screen; frames add a golden-ratio shift.
  let offset = fract(52.9829189 * fract(dot(vec2f(id.xy), vec2f(0.06711056, 0.00583715))) + f32(frame.viewSample) * 0.618034);
  let sunPhase = phase(dot(direction, frame.sunDirection));
  var transmittance = 1.0;
  var light = vec3f(0.0);
  var depthSum = 0.0;
  var t = first + dt * offset;
  for (var step = 0u; step < MAX_STEPS && t < last && transmittance > 0.003; step++) {
    let p = origin + direction * t;
    var sigma = 0.0;
    var source = vec3f(0.0);
    var inside = false;
    var occupied = false;
    var nextEntry = NO_HIT;
    // How far the ray runs on through empty majorant cells of every cloud it is in.
    var empty = NO_HIT;
    for (var i = 0u; i < frame.cloudCount; i++) {
      let segment = spans[i];
      if (t >= segment.x && t < segment.y) {
        inside = true;
        let cloud = clouds[i];
        let v = volumeOf(cloud, p);
        let cell = cellOf(cloud, v);
        if (majorantOf(cloud, cell) <= 0.0) {
          empty = min(empty, cellExit(cloud, v, cloud.toVolume * direction, cell));
        } else {
          occupied = true;
          let d = densityAt(cloud, v);
          if (d > 0.0) {
            let extinction = d * frame.sigma;
            let cached = lightAt(cloud, v);
            let sun = nearSunTransmittance(cloud, p, offset);
            sigma += extinction;
            // The cache is too coarse to light single lobes, so its scattered light is shaded locally:
            // creases see less of the sky and the bright cloud around them, and a lobe's shaded side
            // gets less of the light that scattered in from its sunlit side.
            let crease = mix(1.0, CREASE_LIGHT, smoothstep(0.45, 0.95, enclosureAt(cloud, v)));
            let sided = mix(SHADED_SIDE_LIGHT, LIT_SIDE_LIGHT, pow(sun.y, 0.3));
            source += extinction * frame.albedo * (frame.sunColor * sunPhase * sun.x + cached.rgb * crease * sided);
          }
        }
      } else if (segment.x > t) {
        nextEntry = min(nextEntry, segment.x);
      }
    }

    if (!inside) {
      t = nextEntry + dt * offset;
      continue;
    }

    if (sigma > 0.0) {
      let stepTransmittance = exp(-sigma * dt);
      light += transmittance * source * (1.0 - stepTransmittance) / sigma;
      depthSum += transmittance * (1.0 - stepTransmittance) * t;
      transmittance *= stepTransmittance;
    }
    // Empty cells are skipped to their far side, or to the next cloud the ray enters before it; the
    // pixel's offset carries on past them.
    empty = min(empty, nextEntry - t);
    t += select(max(empty, dt) + dt * offset, dt, occupied);
  }

  var background: vec3f;
  if (toGround < NO_HIT) {
    background = groundRadiance(exp(-sunDepth(origin + direction * toGround)));
  } else {
    background = skyRadiance(direction);
  }

  // Haze sits in front of the clouds at their opacity-weighted depth and in front of the background.
  let fog = fogColor(direction);
  let opacity = 1.0 - transmittance;
  let cloudHaze = haze(origin, direction, depthSum / max(opacity, 1e-4));
  let backgroundHaze = haze(origin, direction, toGround);
  let color = light * cloudHaze + fog * (1.0 - cloudHaze) * opacity
    + transmittance * mix(fog, background, backgroundHaze);

  let index = id.y * frame.width + id.x;
  // While the light still refines, older frames fade out after \`viewHistory\` frames.
  var previous = select(accum[index], vec4f(0.0), frame.viewSample == 0u);
  previous *= min(1.0, frame.viewHistory / max(previous.a, 1.0));
  accum[index] = previous + vec4f(color, 1.0);
}

/**
 * Sun transmittance with the self-shadowing of small billows, which the coarse cache blurs away: a
 * short exact march toward the sun covers the first few light voxels and the cache takes over beyond.
 * The march starts at the pixel's \`offset\`, so its beat against the voxel grid dithers away.
 * Returns the full transmittance and the near part alone, which tells a lobe's lit side from its shade.
 */
fn nearSunTransmittance(cloud: Cloud, p: vec3f, offset: f32) -> vec2f {
  let stride = max(cloud.step * 1.5, cloud.lobeRadius * NEAR_SUN_REACH / NEAR_SUN_STEPS);
  var depth = 0.0;
  for (var k = 0.0; k < NEAR_SUN_STEPS; k += 1.0) {
    let v = volumeOf(cloud, p + frame.sunDirection * (k + offset) * stride);
    if (all(abs(v) < vec3f(1.0))) {
      depth += densityAt(cloud, v);
    }
  }
  let near = exp(-depth * stride * frame.sigma);
  let beyond = lightAt(cloud, volumeOf(cloud, p + frame.sunDirection * stride * NEAR_SUN_STEPS)).a;
  return vec2f(near * beyond, near);
}

/** Distance along the ray from volume point \`v\`, heading \`d\` in volume units, to where it leaves \`cell\`. */
fn cellExit(cloud: Cloud, v: vec3f, d: vec3f, cell: vec3i) -> f32 {
  let size = 2.0 / vec3f(cloud.cells);
  let low = vec3f(cell) * size - 1.0;
  let wall = select(low, low + size, d > vec3f(0.0));
  let safe = select(d, vec3f(1e-9), abs(d) < vec3f(1e-9));
  let exits = select((wall - v) / safe, vec3f(NO_HIT), abs(d) < vec3f(1e-9));
  return max(min(min(exits.x, exits.y), exits.z), 0.0);
}

fn lightAt(cloud: Cloud, v: vec3f) -> vec4f {
  let inside = clamp(v * 0.5 + 0.5, vec3f(LIGHT_HALF_TEXEL), vec3f(1.0 - LIGHT_HALF_TEXEL));
  return textureSampleLevel(lightAtlas, linearSampler, lightOrigin(cloud) + inside * SLOT_UVW, 0.0);
}
`;

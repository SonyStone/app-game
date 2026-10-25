import { ATLAS_SLOTS } from './atlas';
import { MAJORANT_GRID, VOLUME_RESOLUTION } from './bakeShader';

/** Floats per cloud record: center + growth, the 3×3 world-to-volume matrix, atlas origin + slot. */
export const CLOUD_FLOATS = 20;

/** Floats in the per-frame uniform block; see `Frame` in the shader. */
export const FRAME_FLOATS = 40;

/**
 * Volumetric path tracer, one sample per pixel per dispatch, added into `accum` (RGB sum, sample
 * count). Free flights use delta tracking: each cloud is tracked on its own and the nearest real
 * collision wins, which is exact for a sum of media and keeps clouds independent. A coarse
 * majorant grid per cloud lets both trackers skip empty space. Each scattering event adds the sun
 * through a ratio-tracked shadow ray, then continues along a two-lobe Henyey–Greenstein direction.
 * Paths that leave the clouds pick up the sky or the lit ground.
 */
export const traceShader = /* wgsl */ `
struct Frame {
  cameraPosition: vec3f,
  tanHalfFov: f32,
  cameraRight: vec3f,
  aspect: f32,
  cameraUp: vec3f,
  sigma: f32,
  cameraForward: vec3f,
  sampleIndex: u32,
  sunDirection: vec3f,
  cloudCount: u32,
  sunColor: vec3f,
  maxBounces: u32,
  zenith: vec3f,
  width: u32,
  horizon: vec3f,
  height: u32,
  groundAlbedo: vec3f,
  fogDensity: f32,
  seed: u32,
  albedo: f32,
  _pad0: f32,
  _pad1: f32,
}

struct Cloud {
  center: vec3f,
  grow: f32,
  toVolume: mat3x3f,
  atlasOrigin: vec3f,
  slot: u32,
}

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> clouds: array<Cloud>;
@group(0) @binding(2) var atlas: texture_3d<f32>;
@group(0) @binding(3) var atlasSampler: sampler;
@group(0) @binding(4) var<storage, read_write> accum: array<vec4f>;
@group(0) @binding(5) var<storage, read> majorants: array<f32>;

const PI = 3.14159265;
const SLOT_UVW = vec3f(${1 / ATLAS_SLOTS[0]}, ${1 / ATLAS_SLOTS[1]}, ${1 / ATLAS_SLOTS[2]});
const HALF_TEXEL = ${0.5 / VOLUME_RESOLUTION};
const GRID = ${MAJORANT_GRID}i;
const GRID_F = ${MAJORANT_GRID}.0;
const NO_HIT = 1e12;
const G_FORWARD = 0.8;
const G_BACK = -0.3;
const BACK_WEIGHT = 0.2;
const FOG_HEIGHT = 600.0;

var<private> rng: u32;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= frame.width || id.y >= frame.height) {
    return;
  }

  rng = hash(id.x + hash(id.y + hash(frame.seed)));
  let pixel = (vec2f(id.xy) + vec2f(random(), random())) / vec2f(f32(frame.width), f32(frame.height));
  let ndc = vec2f(pixel.x * 2.0 - 1.0, 1.0 - pixel.y * 2.0) * frame.tanHalfFov;
  let primary = normalize(frame.cameraForward + frame.cameraRight * ndc.x * frame.aspect + frame.cameraUp * ndc.y);

  var origin = frame.cameraPosition;
  var direction = primary;
  var throughput = 1.0;
  var radiance = vec3f(0.0);
  var firstDistance = -1.0;
  for (var bounce = 0u; ; bounce++) {
    let toGround = select(NO_HIT, -origin.y / direction.y, direction.y < 0.0);
    let t = freeFlight(origin, direction, toGround);
    if (t < 0.0) {
      if (toGround < NO_HIT) {
        if (bounce == 0u) {
          firstDistance = toGround;
        }
        radiance += throughput * groundRadiance(origin + direction * toGround);
      } else {
        radiance += throughput * skyRadiance(direction);
      }
      break;
    }

    if (bounce == 0u) {
      firstDistance = t;
    }
    origin += direction * t;
    throughput *= frame.albedo;
    let sun = transmittance(origin, frame.sunDirection);
    radiance += throughput * frame.sunColor * phase(dot(direction, frame.sunDirection)) * sun;
    if (bounce + 1u >= frame.maxBounces) {
      break;
    }
    direction = samplePhase(direction);
  }

  // Rays that reach the sky cross the whole haze layer, which softens the horizon into a band.
  let hazeDistance = select(NO_HIT, firstDistance, firstDistance > 0.0);
  let haze = exp(-fogDepth(frame.cameraPosition, primary, hazeDistance));
  radiance = mix(fogColor(primary), radiance, haze);

  let index = id.y * frame.width + id.x;
  let previous = select(accum[index], vec4f(0.0), frame.sampleIndex == 0u);
  let valid = all(radiance == radiance);
  accum[index] = previous + select(vec4f(0.0, 0.0, 0.0, 1.0), vec4f(min(radiance, vec3f(64.0)), 1.0), valid);
}

/** Distance to the nearest real collision before tMax, or −1 when the ray passes every cloud. */
fn freeFlight(origin: vec3f, direction: vec3f, tMax: f32) -> f32 {
  var nearest = tMax;
  var hit = false;
  for (var i = 0u; i < frame.cloudCount; i++) {
    let t = track(i, origin, direction, nearest, false);
    if (t >= 0.0) {
      nearest = t;
      hit = true;
    }
  }
  return select(-1.0, nearest, hit);
}

/** Transmittance toward the sun through every cloud. */
fn transmittance(origin: vec3f, direction: vec3f) -> f32 {
  var result = 1.0;
  for (var i = 0u; i < frame.cloudCount && result > 0.0; i++) {
    result *= track(i, origin, direction, NO_HIT, true);
  }
  return result;
}

/**
 * Walks the ray through one cloud's majorant grid (3D DDA) and tracks against each cell's own
 * majorant, so empty cells cost nothing. With \`shadow\` false it is delta tracking and returns the
 * first real collision before tLimit, or −1. With \`shadow\` true it is ratio tracking and returns
 * the transmittance, with roulette once it gets small.
 */
fn track(index: u32, origin: vec3f, direction: vec3f, tLimit: f32, shadow: bool) -> f32 {
  let cloud = clouds[index];
  let o = cloud.toVolume * (origin - cloud.center);
  var d = cloud.toVolume * direction;
  d = select(d, vec3f(1e-9), abs(d) < vec3f(1e-9));
  let a = (-1.0 - o) / d;
  let b = (1.0 - o) / d;
  let near = min(a, b);
  let far = max(a, b);
  var t = max(max(max(near.x, near.y), near.z), 0.0);
  let end = min(min(min(far.x, far.y), far.z), tLimit);
  if (t >= end) {
    return select(-1.0, 1.0, shadow);
  }

  let gridOrigin = (o * 0.5 + 0.5) * GRID_F;
  let gridDirection = d * (0.5 * GRID_F);
  let ahead = gridDirection > vec3f(0.0);
  var cell = clamp(vec3i(floor(gridOrigin + gridDirection * t)), vec3i(0), vec3i(GRID - 1));
  let stepDirection = select(vec3i(-1), vec3i(1), ahead);
  let tDelta = abs(1.0 / gridDirection);
  var tNext = (vec3f(cell) + select(vec3f(0.0), vec3f(1.0), ahead) - gridOrigin) / gridDirection;
  let cells = cloud.slot * u32(GRID * GRID * GRID);
  var tau = -log(1.0 - random());
  var result = 1.0;
  for (var visit = 0u; visit < 64u && t < end; visit++) {
    let cellEnd = min(min(min(tNext.x, tNext.y), tNext.z), end);
    let majorant = grow(majorants[cells + u32((cell.z * GRID + cell.y) * GRID + cell.x)], cloud.grow);
    if (majorant > 0.0) {
      let sigma = majorant * frame.sigma;
      for (var step = 0u; step < 512u; step++) {
        let flight = tau / sigma;
        if (t + flight >= cellEnd) {
          tau -= (cellEnd - t) * sigma;
          break;
        }

        t += flight;
        tau = -log(1.0 - random());
        let ratio = density(cloud, origin + direction * t) / majorant;
        if (shadow) {
          result *= 1.0 - ratio;
          if (result < 0.1) {
            if (random() < 0.5) {
              return 0.0;
            }
            result *= 2.0;
          }
        } else if (random() < ratio) {
          return t;
        }
      }
    }

    t = cellEnd;
    if (tNext.x < tNext.y && tNext.x < tNext.z) {
      cell.x += stepDirection.x;
      tNext.x += tDelta.x;
    } else if (tNext.y < tNext.z) {
      cell.y += stepDirection.y;
      tNext.y += tDelta.y;
    } else {
      cell.z += stepDirection.z;
      tNext.z += tDelta.z;
    }
    if (any(cell < vec3i(0)) || any(cell >= vec3i(GRID))) {
      break;
    }
  }
  return select(-1.0, result, shadow);
}

/** Density in [0, 1] at a point known to lie in the cloud's volume. */
fn density(cloud: Cloud, p: vec3f) -> f32 {
  let v = cloud.toVolume * (p - cloud.center);
  let inside = clamp(v * 0.5 + 0.5, vec3f(HALF_TEXEL), vec3f(1.0 - HALF_TEXEL));
  let raw = textureSampleLevel(atlas, atlasSampler, cloud.atlasOrigin + inside * SLOT_UVW, 0.0).r;
  return grow(raw, cloud.grow);
}

/** Growth reveals the densest core first; it is monotonic, so it applies to majorants too. */
fn grow(value: f32, amount: f32) -> f32 {
  return saturate((value - (1.0 - amount)) / max(amount, 0.05));
}

fn phase(cosTheta: f32) -> f32 {
  return mix(henyeyGreenstein(cosTheta, G_FORWARD), henyeyGreenstein(cosTheta, G_BACK), BACK_WEIGHT);
}

fn henyeyGreenstein(cosTheta: f32, g: f32) -> f32 {
  let d = 1.0 + g * g - 2.0 * g * cosTheta;
  return (1.0 - g * g) / (4.0 * PI * d * sqrt(d));
}

/** A direction drawn exactly from the two-lobe phase function, so the path weight stays the albedo. */
fn samplePhase(direction: vec3f) -> vec3f {
  let g = select(G_FORWARD, G_BACK, random() < BACK_WEIGHT);
  let s = (1.0 - g * g) / (1.0 - g + 2.0 * g * random());
  let cosTheta = clamp((1.0 + g * g - s * s) / (2.0 * g), -1.0, 1.0);
  let sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));
  let angle = 2.0 * PI * random();
  let sign = select(-1.0, 1.0, direction.z >= 0.0);
  let a = -1.0 / (sign + direction.z);
  let b = direction.x * direction.y * a;
  let tangent = vec3f(1.0 + sign * direction.x * direction.x * a, sign * b, -sign * direction.x);
  let bitangent = vec3f(b, sign + direction.y * direction.y * a, -direction.y);
  return normalize((tangent * cos(angle) + bitangent * sin(angle)) * sinTheta + direction * cosTheta);
}

/** Sky without the sun disk, which arrives through next-event estimation instead. */
fn skyRadiance(direction: vec3f) -> vec3f {
  let height = max(direction.y, 0.0);
  let mu = max(dot(direction, frame.sunDirection), 0.0);
  let glow = frame.sunColor * (0.003 * pow(mu, 3.0) + 0.02 * pow(mu, 24.0));
  return mix(frame.horizon, frame.zenith, 1.0 - exp(-height * 9.0)) + glow;
}

/** Diffuse ground lit by the sun through the clouds and by a uniform sky. */
fn groundRadiance(p: vec3f) -> vec3f {
  let sun = frame.sunColor * max(frame.sunDirection.y, 0.0) * transmittance(p, frame.sunDirection);
  let sky = mix(frame.horizon, frame.zenith, 0.6) * PI;
  return frame.groundAlbedo / PI * (sun + sky);
}

/** Haze takes the sky's color just above the horizon in the ray's heading; straight down it is plain horizon. */
fn fogColor(direction: vec3f) -> vec3f {
  let heading = length(direction.xz);
  if (heading < 1e-4) {
    return frame.horizon;
  }

  let toward = skyRadiance(normalize(vec3f(direction.x / heading, 0.02, direction.z / heading)));
  return mix(frame.horizon, toward, saturate(heading * 3.0));
}

/** Optical depth of an exponential haze layer along a segment of the ray; NO_HIT means to infinity. */
fn fogDepth(origin: vec3f, direction: vec3f, distance: f32) -> f32 {
  let scale = frame.fogDensity * exp(-origin.y / FOG_HEIGHT);
  if (distance >= NO_HIT) {
    return scale * FOG_HEIGHT / max(direction.y, 1e-4);
  }

  let k = direction.y * distance / FOG_HEIGHT;
  let shape = select((1.0 - exp(-k)) / k, 1.0 - 0.5 * k, abs(k) < 1e-3);
  return scale * distance * shape;
}

fn random() -> f32 {
  rng = rng * 747796405u + 2891336453u;
  var word = ((rng >> ((rng >> 28u) + 4u)) ^ rng) * 277803737u;
  word = (word >> 22u) ^ word;
  return f32(word >> 8u) / 16777216.0;
}

fn hash(value: u32) -> u32 {
  let state = value * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
`;

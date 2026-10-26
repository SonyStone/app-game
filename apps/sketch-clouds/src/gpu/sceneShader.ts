import { CELL_VOXELS } from '../scene/cloudShape';
import { ATLAS_CELLS, LIGHT_SLOTS } from './atlas';

/** Floats per cloud record; see `Cloud` in the shader. */
export const CLOUD_FLOATS = 48;

/** Floats in the per-frame uniform block; see `Frame` in the shader. */
export const FRAME_FLOATS = 48;

/** Edge length of one cloud's light cache in voxels. */
export const LIGHT_RESOLUTION = 48;

/** Lobe radii the detail noise spans before it repeats; its finest octave is 1/16 of that. */
export const DETAIL_TILE = 4;

/** WGSL for the per-frame uniform block and the per-cloud records every pass reads. */
export const sceneStructs = /* wgsl */ `
struct Frame {
  cameraPosition: vec3f,
  tanHalfFov: f32,
  cameraRight: vec3f,
  aspect: f32,
  cameraUp: vec3f,
  sigma: f32,
  cameraForward: vec3f,
  viewSample: u32,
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
  /** How many clouds, first in \`clouds\`, still refine their light and get gathered. */
  lightClouds: u32,
  lightPaths: u32,
  jitter: vec2f,
  viewHistory: f32,
  /** The gather visits one in \`lightStride\` light voxels, scattered, those whose hash matches \`lightPhase\`. */
  lightPhase: u32,
  lightStride: u32,
  _pad1: u32,
  _pad2: u32,
  _pad3: u32,
}

struct Cloud {
  center: vec3f,
  /** Density scale while the cloud grows: low at first, so young clouds are translucent. */
  condensation: f32,
  toVolume: mat3x3f,
  fromVolume: mat3x3f,
  /** Where the cloud's block starts in the density atlas, in texture coordinates. */
  atlasOrigin: vec3f,
  /** The cloud's light cache slot. */
  slot: u32,
  /** The block's size in texture coordinates. */
  atlasSize: vec3f,
  /** The view's march step: one voxel along the volume's shortest world axis. */
  step: f32,
  /** The block's first cell in the atlas' majorant grid. */
  cellOrigin: vec3u,
  lobeRadius: f32,
  /** Majorant cells along each axis of the block. */
  cells: vec3u,
  /** Nonzero when the cloud's light changed this frame and its gathered light restarts. */
  lightReset: u32,
  /** Volume coordinates times this give detail noise coordinates. */
  detail: vec3f,
  _pad0: f32,
}
`;

/**
 * WGSL shared by the light and view passes: the frame and cloud records in bind group 0 with the
 * density atlas and majorant grids, and the functions that read them. Clouds are independent media:
 * a cloud is sampled only through its own volume, so editing one never changes another's density.
 */
export const sceneShader = /* wgsl */ `
${sceneStructs}

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> clouds: array<Cloud>;
@group(0) @binding(2) var densityAtlas: texture_3d<f32>;
@group(0) @binding(3) var linearSampler: sampler;
@group(0) @binding(4) var<storage, read> majorants: array<f32>;
@group(0) @binding(5) var detailNoise: texture_3d<f32>;
@group(0) @binding(6) var repeatSampler: sampler;

const PI = 3.14159265;
const NO_HIT = 1e12;
const SLOTS = vec3u(${LIGHT_SLOTS[0]}u, ${LIGHT_SLOTS[1]}u, ${LIGHT_SLOTS[2]}u);
const SLOT_UVW = vec3f(${1 / LIGHT_SLOTS[0]}, ${1 / LIGHT_SLOTS[1]}, ${1 / LIGHT_SLOTS[2]});
const LIGHT_RES = ${LIGHT_RESOLUTION}u;
const LIGHT_HALF_TEXEL = ${0.5 / LIGHT_RESOLUTION};
const CELL_VOXELS = ${CELL_VOXELS}.0;
const ATLAS_CELLS = vec3u(${ATLAS_CELLS.join('u, ')}u);
const G_FORWARD = 0.8;
const G_BACK = -0.3;
const BACK_WEIGHT = 0.2;
const FOG_HEIGHT = 600.0;
const EROSION = 0.35;

/** The point in the cloud's volume cube, where [-1, 1]³ is the baked box. */
fn volumeOf(cloud: Cloud, p: vec3f) -> vec3f {
  return cloud.toVolume * (p - cloud.center);
}

/**
 * Density in [0, 1] at volume point \`v\`, which must lie in the cube. The baked shape already has
 * its lobes (see \`bakeShader\`) and a broad soft edge; the tiling detail noise only erodes that edge
 * a little, creases first, with residual detail finer than the baked voxels: billowy on a grown
 * cloud, ragged wisps while it condenses. The core, where the bake saturates, is left whole. Erosion
 * only lowers density, so the majorants stay valid.
 */
fn densityAt(cloud: Cloud, v: vec3f) -> f32 {
  let base = bakedAt(cloud, v, 0.0);
  if (base <= 0.0 || base >= 1.0) {
    return base * cloud.condensation;
  }

  let noise = textureSampleLevel(detailNoise, repeatSampler, v * cloud.detail, 0.0).rg;
  let detail = mix(noise.g, noise.r, smoothstep(0.3, 1.0, cloud.condensation));
  let erosion = (1.0 - detail) * EROSION;
  return saturate((base - erosion) / (1.0 - erosion)) * cloud.condensation;
}

/** The baked density blurred over about four voxels: high in creases and inside, lower on lobe tops. */
fn enclosureAt(cloud: Cloud, v: vec3f) -> f32 {
  return bakedAt(cloud, v, 2.0);
}

/** The baked density at volume point \`v\` from mip \`level\`, sampled half a texel inside the cloud's block. */
fn bakedAt(cloud: Cloud, v: vec3f, level: f32) -> f32 {
  let half = 0.5 / (vec3f(cloud.cells) * (CELL_VOXELS / exp2(level)));
  let inside = clamp(v * 0.5 + 0.5, half, 1.0 - half);
  return textureSampleLevel(densityAtlas, linearSampler, cloud.atlasOrigin + inside * cloud.atlasSize, level).r;
}

/** The majorant cell holding volume point \`v\`, clamped into the cloud's block. */
fn cellOf(cloud: Cloud, v: vec3f) -> vec3i {
  return clamp(vec3i(floor((v * 0.5 + 0.5) * vec3f(cloud.cells))), vec3i(0), vec3i(cloud.cells) - 1);
}

/** The cloud's majorant in its block's \`cell\`, which must lie inside the block. */
fn majorantOf(cloud: Cloud, cell: vec3i) -> f32 {
  let at = cloud.cellOrigin + vec3u(cell);
  return majorants[(at.z * ATLAS_CELLS.y + at.y) * ATLAS_CELLS.x + at.x] * cloud.condensation;
}

/** Where the cloud's light cache slot starts in the light atlas, in texture coordinates. */
fn lightOrigin(cloud: Cloud) -> vec3f {
  return vec3f(slotTexel(cloud.slot, 1u)) * SLOT_UVW;
}

/** Entry and exit distances of the ray through the cloud's volume cube; empty when x >= y. */
fn span(cloud: Cloud, origin: vec3f, direction: vec3f) -> vec2f {
  let o = volumeOf(cloud, origin);
  var d = cloud.toVolume * direction;
  d = select(d, vec3f(1e-9), abs(d) < vec3f(1e-9));
  let a = (-1.0 - o) / d;
  let b = (1.0 - o) / d;
  let near = min(a, b);
  let far = max(a, b);
  return vec2f(max(max(near.x, near.y), near.z), min(min(far.x, far.y), far.z));
}

/**
 * Delta tracking through every cloud: each is tracked on its own and the nearest real collision
 * wins, which is exact for a sum of media. Returns the distance and cloud index, or x < 0 when the
 * ray passes every cloud before tMax.
 */
fn freeFlight(origin: vec3f, direction: vec3f, tMax: f32) -> vec2f {
  var nearest = tMax;
  var hit = -1.0;
  for (var i = 0u; i < frame.cloudCount; i++) {
    let t = track(clouds[i], origin, direction, nearest);
    if (t >= 0.0) {
      nearest = t;
      hit = f32(i);
    }
  }
  return select(vec2f(-1.0), vec2f(nearest, hit), hit >= 0.0);
}

/**
 * Walks the ray through one cloud's majorant grid (3D DDA) and delta-tracks against each cell's own
 * majorant, so empty cells cost nothing. Returns the first real collision before tLimit, or −1.
 */
fn track(cloud: Cloud, origin: vec3f, direction: vec3f, tLimit: f32) -> f32 {
  let o = volumeOf(cloud, origin);
  var d = cloud.toVolume * direction;
  d = select(d, vec3f(1e-9), abs(d) < vec3f(1e-9));
  let a = (-1.0 - o) / d;
  let b = (1.0 - o) / d;
  let near = min(a, b);
  let far = max(a, b);
  var t = max(max(max(near.x, near.y), near.z), 0.0);
  let end = min(min(min(far.x, far.y), far.z), tLimit);
  if (t >= end) {
    return -1.0;
  }

  let cells = vec3f(cloud.cells);
  let gridOrigin = (o * 0.5 + 0.5) * cells;
  let gridDirection = d * (0.5 * cells);
  let ahead = gridDirection > vec3f(0.0);
  var cell = clamp(vec3i(floor(gridOrigin + gridDirection * t)), vec3i(0), vec3i(cloud.cells) - 1);
  let stepDirection = select(vec3i(-1), vec3i(1), ahead);
  let tDelta = abs(1.0 / gridDirection);
  var tNext = (vec3f(cell) + select(vec3f(0.0), vec3f(1.0), ahead) - gridOrigin) / gridDirection;
  var tau = -log(1.0 - random());
  for (var visit = 0u; visit < 256u && t < end; visit++) {
    let cellEnd = min(min(min(tNext.x, tNext.y), tNext.z), end);
    let majorant = majorantOf(cloud, cell);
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
        if (random() * majorant < densityAt(cloud, volumeOf(cloud, origin + direction * t))) {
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
    if (any(cell < vec3i(0)) || any(cell >= vec3i(cloud.cells))) {
      break;
    }
  }
  return -1.0;
}

/**
 * Optical depth from \`p\` toward the sun through every cloud, by a fixed-step march with no noise.
 * Steps keep one length per cloud, with a shorter last step, so the result varies smoothly with \`p\`.
 */
fn sunDepth(p: vec3f) -> f32 {
  var depth = 0.0;
  for (var i = 0u; i < frame.cloudCount; i++) {
    let cloud = clouds[i];
    let segment = span(cloud, p, frame.sunDirection);
    let start = max(segment.x, 0.0);
    let length = segment.y - start;
    if (length <= 0.0) {
      continue;
    }

    let dt = max(cloud.step * 2.0, length / 96.0);
    let whole = floor(length / dt);
    var sum = 0.0;
    for (var k = 0.0; k <= whole; k += 1.0) {
      let size = min(dt, length - k * dt);
      if (size <= 0.0) {
        break;
      }

      let v = volumeOf(cloud, p + frame.sunDirection * (start + k * dt + size * 0.5));
      if (majorantOf(cloud, cellOf(cloud, v)) > 0.0) {
        sum += densityAt(cloud, v) * size;
      }
    }
    depth += sum * frame.sigma;
  }
  return depth;
}

/** Texel origin of a slot in an atlas whose slots are \`resolution\` texels wide. */
fn slotTexel(slot: u32, resolution: u32) -> vec3u {
  return vec3u(slot % SLOTS.x, (slot / SLOTS.x) % SLOTS.y, slot / (SLOTS.x * SLOTS.y)) * resolution;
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
  return around(direction, cosTheta);
}

fn sampleSphere() -> vec3f {
  return around(vec3f(0.0, 0.0, 1.0), random() * 2.0 - 1.0);
}

/** A unit vector at angle acos(cosTheta) from \`axis\`, at a random turn around it. */
fn around(axis: vec3f, cosTheta: f32) -> vec3f {
  let sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));
  let angle = 2.0 * PI * random();
  let sign = select(-1.0, 1.0, axis.z >= 0.0);
  let a = -1.0 / (sign + axis.z);
  let b = axis.x * axis.y * a;
  let tangent = vec3f(1.0 + sign * axis.x * axis.x * a, sign * b, -sign * axis.x);
  let bitangent = vec3f(b, sign + axis.y * axis.y * a, -axis.y);
  return normalize((tangent * cos(angle) + bitangent * sin(angle)) * sinTheta + axis * cosTheta);
}

/** Sky without the sun disk, which arrives as a separate term. */
fn skyRadiance(direction: vec3f) -> vec3f {
  let height = max(direction.y, 0.0);
  let mu = max(dot(direction, frame.sunDirection), 0.0);
  let glow = frame.sunColor * (0.003 * pow(mu, 3.0) + 0.02 * pow(mu, 24.0));
  return mix(frame.horizon, frame.zenith, 1.0 - exp(-height * 9.0)) + glow;
}

/** Diffuse ground lit by the sun, dimmed by \`sunTransmittance\`, and by a uniform sky. */
fn groundRadiance(sunTransmittance: f32) -> vec3f {
  let sun = frame.sunColor * max(frame.sunDirection.y, 0.0) * sunTransmittance;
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

/** Transmittance of the exponential haze layer along the ray up to \`distance\`; NO_HIT means to infinity. */
fn haze(origin: vec3f, direction: vec3f, distance: f32) -> f32 {
  let scale = frame.fogDensity * exp(-origin.y / FOG_HEIGHT);
  if (distance >= NO_HIT) {
    return exp(-scale * FOG_HEIGHT / max(direction.y, 1e-4));
  }

  let k = direction.y * distance / FOG_HEIGHT;
  let shape = select((1.0 - exp(-k)) / k, 1.0 - 0.5 * k, abs(k) < 1e-3);
  return exp(-scale * distance * shape);
}

var<private> rng: u32;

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

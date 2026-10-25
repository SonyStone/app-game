import { sceneShader } from './sceneShader';

/**
 * The light cache. Every cloud keeps a coarse voxel grid in its own volume space holding two things
 * that do not depend on the camera: the sun's transmittance (a fixed-step march, so it has no noise)
 * and the mean radiance arriving from every direction except the direct sun, which carries all the
 * multiple scattering plus sky and ground light. The second is a Monte Carlo average that grows by a
 * few paths per voxel each frame and restarts only when the light changes. Camera moves leave both
 * untouched, which is why turning the view never makes the image grainy.
 *
 * Every pass runs one invocation per voxel of the clouds it covers: `gid.z` spans their grids
 * stacked, starting at `frame.lightOffset` and wrapping around. The sun and resolve passes cover every
 * cloud. The gather covers only the first `frame.lightClouds`, those still refining, and a frame may
 * gather only some of their slices, so the light work per frame stays within budget however many
 * clouds there are; the next frame continues where it stopped.
 */
const voxelPrelude = /* wgsl */ `
/** The voxel an invocation owns: its cloud, its index in the slot-major buffers and world position. */
struct Voxel {
  cloud: Cloud,
  index: u32,
  coord: vec3u,
  volume: vec3f,
}

fn voxelOf(gid: vec3u, cloudCount: u32) -> Voxel {
  let slice = (gid.z + frame.lightOffset) % (LIGHT_RES * cloudCount);
  let cloud = clouds[slice / LIGHT_RES];
  let coord = vec3u(gid.x, gid.y, slice % LIGHT_RES);
  let index = cloud.slot * LIGHT_RES * LIGHT_RES * LIGHT_RES + (coord.z * LIGHT_RES + coord.y) * LIGHT_RES + coord.x;
  return Voxel(cloud, index, coord, (vec3f(coord) + 0.5) / f32(LIGHT_RES) * 2.0 - 1.0);
}

fn inRange(gid: vec3u) -> bool {
  return gid.x < LIGHT_RES && gid.y < LIGHT_RES && gid.z < LIGHT_RES * frame.cloudCount;
}
`;

/**
 * Writes each voxel's sun transmittance through every cloud. In clouds whose light changed
 * (`Cloud.lightReset`) it also turns each voxel's gathered light into a weak prior: the old mean
 * stays, counted as `KEPT_PATHS` paths, so slices the gather has not reached yet keep a close guess
 * instead of going dark.
 */
export const sunShader = /* wgsl */ `
${sceneShader}
${voxelPrelude}
@group(1) @binding(0) var<storage, read_write> sunTransmittance: array<f32>;
@group(1) @binding(1) var<storage, read_write> lightSum: array<vec4f>;

const KEPT_PATHS = 2.0;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (!inRange(gid)) {
    return;
  }

  let voxel = voxelOf(gid, frame.cloudCount);
  let p = voxel.cloud.center + voxel.cloud.fromVolume * voxel.volume;
  sunTransmittance[voxel.index] = exp(-sunDepth(p));
  if (voxel.cloud.lightReset != 0u) {
    let sum = lightSum[voxel.index];
    lightSum[voxel.index] = sum * min(1.0, KEPT_PATHS / max(sum.a, 1e-6));
  }
}
`;

/**
 * Adds \`frame.lightPaths\` paths to each voxel's estimate of the mean incoming radiance without the
 * direct sun. A path leaves the voxel in a uniform direction and is delta-tracked through all clouds;
 * every scattering event adds the sun through the cached transmittance, so no shadow rays are traced.
 * Voxels with no density nearby are skipped: the view never samples their light.
 */
export const gatherShader = /* wgsl */ `
${sceneShader}
${voxelPrelude}
@group(1) @binding(0) var<storage, read_write> lightSum: array<vec4f>;
@group(1) @binding(1) var lightAtlas: texture_3d<f32>;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (!inRange(gid)) {
    return;
  }

  let voxel = voxelOf(gid, frame.lightClouds);
  if (!nearCloud(voxel.cloud, voxel.volume)) {
    return;
  }

  rng = hash(voxel.index ^ hash(frame.seed));
  let start = voxel.cloud.center + voxel.cloud.fromVolume * voxel.volume;
  var sum = vec3f(0.0);
  for (var path = 0u; path < frame.lightPaths; path++) {
    sum += incoming(start, sampleSphere());
  }
  lightSum[voxel.index] += vec4f(sum, f32(frame.lightPaths));
}

/** Whether any majorant cell around the voxel holds density. */
fn nearCloud(cloud: Cloud, volume: vec3f) -> bool {
  let cell = cellOf(volume);
  for (var z = -1; z <= 1; z++) {
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let neighbour = cell + vec3i(x, y, z);
        if (all(neighbour >= vec3i(0)) && all(neighbour < vec3i(GRID)) && majorantOf(cloud, neighbour) > 0.0) {
          return true;
        }
      }
    }
  }
  return false;
}

/** Radiance arriving at \`origin\` from \`direction\`, leaving out sunlight that never scattered. */
fn incoming(origin: vec3f, direction: vec3f) -> vec3f {
  var position = origin;
  var heading = direction;
  var throughput = 1.0;
  var radiance = vec3f(0.0);
  for (var bounce = 0u; bounce < frame.maxBounces; bounce++) {
    let toGround = select(NO_HIT, -position.y / heading.y, heading.y < 0.0);
    let hit = freeFlight(position, heading, toGround);
    if (hit.x < 0.0) {
      // Ground bounce light is faint, so it skips the cloud shadow march.
      radiance += throughput * select(skyRadiance(heading), groundRadiance(1.0), toGround < NO_HIT);
      return radiance;
    }

    position += heading * hit.x;
    throughput *= frame.albedo;
    let sun = lightAt(clouds[u32(hit.y)], position).a;
    radiance += throughput * frame.sunColor * phase(dot(heading, frame.sunDirection)) * sun;
    heading = samplePhase(heading);
  }
  return radiance;
}

fn lightAt(cloud: Cloud, p: vec3f) -> vec4f {
  let v = clamp(volumeOf(cloud, p) * 0.5 + 0.5, vec3f(LIGHT_HALF_TEXEL), vec3f(1.0 - LIGHT_HALF_TEXEL));
  return textureSampleLevel(lightAtlas, linearSampler, cloud.atlasOrigin + v * SLOT_UVW, 0.0);
}
`;

/** Packs each voxel's averaged incoming radiance and sun transmittance into the filterable light atlas. */
export const resolveShader = /* wgsl */ `
${sceneShader}
${voxelPrelude}
@group(1) @binding(0) var<storage, read> lightSum: array<vec4f>;
@group(1) @binding(1) var<storage, read> sunTransmittance: array<f32>;
@group(1) @binding(2) var lightAtlas: texture_storage_3d<rgba16float, write>;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (!inRange(gid)) {
    return;
  }

  let voxel = voxelOf(gid, frame.cloudCount);
  let sum = lightSum[voxel.index];
  let texel = slotTexel(voxel.cloud.slot, LIGHT_RES) + voxel.coord;
  textureStore(lightAtlas, texel, vec4f(sum.rgb / max(sum.a, 1.0), sunTransmittance[voxel.index]));
}
`;

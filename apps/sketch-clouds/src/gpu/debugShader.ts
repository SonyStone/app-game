import { lobeNoiseWgsl, MAJORANT_GRID } from './bakeShader';
import { sceneShader, sceneStructs } from './sceneShader';

/** Most cubes the debug view draws: one per occupied majorant cell. */
export const MAX_DEBUG_CUBES = 65536;

/** Most lobe spheres the debug view draws. */
export const MAX_DEBUG_SPHERES = 65536;

/** Bytes per cube and per sphere record; see `Cube` and `Sphere` in the shaders. */
export const DEBUG_CUBE_BYTES = 16;
export const DEBUG_SPHERE_BYTES = 32;

/** Lobe cells one sphere-build invocation row covers per workgroup along x and z. */
export const DEBUG_SPHERE_GROUP = 8;

/** WGSL records the build pass writes and the draw pass reads. */
const debugRecords = /* wgsl */ `
/** An occupied majorant cell of cloud \`cloud\`; \`cell\` packs x | y << 8 | z << 16. */
struct Cube {
  cloud: u32,
  cell: u32,
  strength: f32,
  _pad0: f32,
}

/** A lobe in world space; \`octave\` is 0 for the large lobes and 1 for the finer ones. */
struct Sphere {
  center: vec3f,
  radius: f32,
  strength: f32,
  octave: f32,
  _pad0: f32,
  _pad1: f32,
}
`;

/**
 * Collects what the debug view draws from the baked clouds, as the generation left them this frame.
 * `cubesMain` lists the outer shell of the majorant cells holding density, the coarse blocks the
 * tracers skip through: cells with an empty neighbour, so the inside does not clutter the view. `spheresMain` lists the lobes: the Worley feature points of both octaves the bake carves
 * the body with, where they sit in the cloud's soft surface band, so only lobes that shape the
 * outside show. Both append through atomics to the indirect draw arguments in `draws`, which must
 * hold `[36, 0, 0, 0, 6, 0, 0, 0]` before the pass.
 */
export const debugBuildShader = /* wgsl */ `
${sceneShader}
${lobeNoiseWgsl}
${debugRecords}
@group(1) @binding(0) var<storage, read_write> draws: array<atomic<u32>, 8>;
@group(1) @binding(1) var<storage, read_write> cubes: array<Cube>;
@group(1) @binding(2) var<storage, read_write> spheres: array<Sphere>;

/** Lobe sphere radius in cells of its octave; lobes about this size bulge out of the body. */
const SPHERE_SIZE = 0.45;

@compute @workgroup_size(4, 4, 4)
fn cubesMain(@builtin(global_invocation_id) gid: vec3u) {
  let index = gid.z / u32(GRID);
  if (index >= frame.cloudCount) {
    return;
  }

  let cloud = clouds[index];
  let cell = vec3i(vec3u(gid.x, gid.y, gid.z % u32(GRID)));
  let strength = majorantOf(cloud, cell);
  if (strength <= 0.0 || !onShell(cloud, cell)) {
    return;
  }

  let slot = atomicAdd(&draws[1], 1u);
  if (slot < ${MAX_DEBUG_CUBES}u) {
    cubes[slot] = Cube(index, u32(cell.x) | (u32(cell.y) << 8u) | (u32(cell.z) << 16u), strength, 0.0);
  }
}

/** Whether a face neighbour of the cell is empty or off the grid. */
fn onShell(cloud: Cloud, cell: vec3i) -> bool {
  for (var axis = 0; axis < 3; axis++) {
    for (var side = -1; side <= 1; side += 2) {
      var neighbour = cell;
      neighbour[axis] += side;
      if (any(neighbour < vec3i(0)) || any(neighbour >= vec3i(GRID)) || majorantOf(cloud, neighbour) <= 0.0) {
        return true;
      }
    }
  }
  return false;
}

/** One invocation per lobe cell column (x, z) of one octave of one cloud: \`gid.z\` is cloud * 2 + octave. */
@compute @workgroup_size(${DEBUG_SPHERE_GROUP}, ${DEBUG_SPHERE_GROUP}, 1)
fn spheresMain(@builtin(global_invocation_id) gid: vec3u) {
  let index = gid.z / 2u;
  if (index >= frame.cloudCount) {
    return;
  }

  let cloud = clouds[index];
  let octave = gid.z % 2u;
  let scale = select(1.0, LOBE_OCTAVE, octave == 1u);
  // Volume coordinates times this are lobe radii from the volume center, as in the bake.
  let reach = vec3f(cloud.detailX, cloud.detailY, cloud.detailZ) * DETAIL_TILE;
  let shift = lobeSpace(vec3f(0.0), cloud.lobeSeed);
  let first = vec3i(floor((shift - reach) * scale));
  let count = vec3i(floor((shift + reach) * scale)) - first + 1;
  if (i32(gid.x) >= count.x || i32(gid.y) >= count.z) {
    return;
  }

  for (var y = 0; y < count.y; y++) {
    let cell = first + vec3i(i32(gid.x), y, i32(gid.y));
    let v = ((vec3f(cell) + hash3(cell)) / scale - shift) / reach;
    if (any(abs(v) >= vec3f(1.0))) {
      continue;
    }

    let inside = clamp(v * 0.5 + 0.5, vec3f(DENSITY_HALF_TEXEL), vec3f(1.0 - DENSITY_HALF_TEXEL));
    let baked = textureSampleLevel(densityAtlas, linearSampler, cloud.atlasOrigin + inside * SLOT_UVW, 0.0).r;
    if (baked < 0.1 || baked > 0.9) {
      continue;
    }

    let slot = atomicAdd(&draws[5], 1u);
    if (slot < ${MAX_DEBUG_SPHERES}u) {
      let center = cloud.center + cloud.fromVolume * v;
      spheres[slot] = Sphere(center, SPHERE_SIZE / scale * cloud.lobeRadius, baked * cloud.condensation, f32(octave), 0.0, 0.0);
    }
  }
}
`;

/**
 * Draws the debug view over black, after the author's debug renders: the occupied majorant cells as
 * translucent boxes with bright edges, and the lobes as translucent shaded spheres (camera-facing
 * discs). Both are blended in any order with premultiplied alpha, so they need no sorting.
 */
export const debugDrawShader = /* wgsl */ `
${sceneStructs}
${debugRecords}
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> clouds: array<Cloud>;
@group(0) @binding(2) var<storage, read> cubes: array<Cube>;
@group(0) @binding(3) var<storage, read> spheres: array<Sphere>;

const GRID_F = ${MAJORANT_GRID}.0;
/** Share of a majorant cell its box fills, so neighbouring boxes stay apart. */
const CUBE_FILL = 0.86;
const NEAR = 1.0;

struct CubeVertex {
  @builtin(position) position: vec4f,
  @location(0) normal: vec3f,
  @location(1) face: vec2f,
  @location(2) strength: f32,
}

@vertex
fn cubeVertex(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> CubeVertex {
  var out: CubeVertex;
  if (instance >= ${MAX_DEBUG_CUBES}u) {
    out.position = vec4f(0.0, 0.0, -1.0, 1.0);
    return out;
  }

  let cube = cubes[instance];
  let cloud = clouds[cube.cloud];
  // Six faces of two triangles; each face spans two axes around the axis it faces.
  let faceIndex = vertex / 6u;
  let axis = faceIndex % 3u;
  let side = select(-1.0, 1.0, faceIndex >= 3u);
  var corners = array<vec2f, 6>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0), vec2f(0.0, 0.0), vec2f(1.0, 1.0), vec2f(0.0, 1.0));
  let face = corners[vertex % 6u];
  var local = vec3f(0.0);
  var normal = vec3f(0.0);
  local[axis] = side;
  local[(axis + 1u) % 3u] = face.x * 2.0 - 1.0;
  local[(axis + 2u) % 3u] = face.y * 2.0 - 1.0;
  normal[axis] = side;

  let cell = vec3f(f32(cube.cell & 255u), f32((cube.cell >> 8u) & 255u), f32(cube.cell >> 16u));
  let v = ((cell + 0.5 + local * 0.5 * CUBE_FILL) / GRID_F) * 2.0 - 1.0;
  out.position = clipOf(cloud.center + cloud.fromVolume * v);
  out.normal = normalize(transpose(cloud.toVolume) * normal);
  out.face = face;
  out.strength = cube.strength;
  return out;
}

@fragment
fn cubeFragment(in: CubeVertex) -> @location(0) vec4f {
  let edge = min(min(in.face.x, 1.0 - in.face.x), min(in.face.y, 1.0 - in.face.y));
  let line = 1.0 - smoothstep(0.015, 0.045, edge);
  let lit = 0.3 + 0.45 * max(dot(in.normal, frame.sunDirection), 0.0) + 0.35 * max(in.normal.y, 0.0);
  let alpha = (0.1 + 0.2 * line) * (0.4 + 0.6 * in.strength);
  return vec4f(vec3f(1.0, 0.97, 0.92) * lit * alpha, alpha);
}

struct SphereVertex {
  @builtin(position) position: vec4f,
  @location(0) disc: vec2f,
  @location(1) strength: f32,
  @location(2) octave: f32,
}

@vertex
fn sphereVertex(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> SphereVertex {
  var out: SphereVertex;
  if (instance >= ${MAX_DEBUG_SPHERES}u) {
    out.position = vec4f(0.0, 0.0, -1.0, 1.0);
    return out;
  }

  let sphere = spheres[instance];
  var corners = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0));
  let disc = corners[vertex];
  let p = sphere.center + (frame.cameraRight * disc.x + frame.cameraUp * disc.y) * sphere.radius;
  out.position = clipOf(p);
  out.disc = disc;
  out.strength = sphere.strength;
  out.octave = sphere.octave;
  return out;
}

@fragment
fn sphereFragment(in: SphereVertex) -> @location(0) vec4f {
  let r2 = dot(in.disc, in.disc);
  if (r2 >= 1.0) {
    discard;
  }

  // The sphere's normal as seen from the camera, for a little sun shading and a brighter rim.
  let toward = sqrt(1.0 - r2);
  let normal = frame.cameraRight * in.disc.x + frame.cameraUp * in.disc.y - frame.cameraForward * toward;
  let lit = 0.45 + 0.55 * max(dot(normal, frame.sunDirection), 0.0);
  let rim = pow(1.0 - toward, 2.0);
  let alpha = (0.12 + 0.4 * rim) * (0.4 + 0.6 * in.strength) * smoothstep(1.0, 0.94, sqrt(r2));
  let tint = select(vec3f(0.85, 0.92, 1.0), vec3f(0.7, 0.85, 1.0), in.octave > 0.5);
  return vec4f(tint * lit * alpha, alpha);
}

/** Clip position of world point \`p\` for the frame's camera; depth runs from the near plane outward. */
fn clipOf(p: vec3f) -> vec4f {
  let offset = p - frame.cameraPosition;
  let depth = dot(offset, frame.cameraForward);
  return vec4f(
    dot(offset, frame.cameraRight) / (frame.tanHalfFov * frame.aspect),
    dot(offset, frame.cameraUp) / frame.tanHalfFov,
    depth - NEAR,
    depth
  );
}
`;

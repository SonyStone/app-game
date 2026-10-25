import { ATLAS_CELLS, MAX_CLOUDS } from './atlas';
import { sceneShader, sceneStructs } from './sceneShader';

/** Most cubes the debug view draws: one per occupied majorant cell. */
export const MAX_DEBUG_CUBES = 65536;

/** Most spheres the debug view draws: every sphere of every cloud. */
export const MAX_DEBUG_SPHERES = MAX_CLOUDS * 8192;

/** Bytes per cube and per sphere record; see `Cube` and `Sphere` in the shaders. */
export const DEBUG_CUBE_BYTES = 16;
export const DEBUG_SPHERE_BYTES = 32;

/** WGSL records the build pass writes and the draw pass reads. */
const debugRecords = /* wgsl */ `
/** An occupied majorant cell of cloud \`cloud\`; \`cell\` packs x | y << 8 | z << 16. */
struct Cube {
  cloud: u32,
  cell: u32,
  strength: f32,
  _pad0: f32,
}

/**
 * A cloud's sphere in world space; \`strength\` is how far it has condensed, \`level\` its level in
 * the hierarchy and \`base\` the world height of its cloud's base, which cuts it.
 */
struct Sphere {
  center: vec3f,
  radius: f32,
  strength: f32,
  level: f32,
  base: f32,
  _pad0: f32,
}
`;

/**
 * Lists the outer shell of the majorant cells holding density, the blocks the tracers skip through:
 * cells with an empty neighbour, so the inside does not clutter the view. Every cell is
 * `CELL_VOXELS` voxels of `VOXEL_METERS`, so the cells are cubes of one size in every cloud.
 * Appends through an atomic to the indirect draw arguments in `draws`, which must hold
 * `[36, 0, 0, 0]` before the pass. `gid.z` spans the clouds' blocks stacked, `ATLAS_CELLS[2]` each.
 */
export const debugCubesShader = /* wgsl */ `
${sceneShader}
${debugRecords}
@group(1) @binding(0) var<storage, read_write> draws: array<atomic<u32>, 4>;
@group(1) @binding(1) var<storage, read_write> cubes: array<Cube>;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let index = gid.z / ${ATLAS_CELLS[2]}u;
  if (index >= frame.cloudCount) {
    return;
  }

  let cloud = clouds[index];
  let cell = vec3i(vec3u(gid.x, gid.y, gid.z % ${ATLAS_CELLS[2]}u));
  if (any(cell >= vec3i(cloud.cells))) {
    return;
  }

  let strength = majorantOf(cloud, cell);
  if (strength <= 0.0 || !onShell(cloud, cell)) {
    return;
  }

  let slot = atomicAdd(&draws[1], 1u);
  if (slot < ${MAX_DEBUG_CUBES}u) {
    cubes[slot] = Cube(index, u32(cell.x) | (u32(cell.y) << 8u) | (u32(cell.z) << 16u), strength, 0.0);
  }
}

/** Whether a face neighbour of the cell is empty or outside the block. */
fn onShell(cloud: Cloud, cell: vec3i) -> bool {
  for (var axis = 0; axis < 3; axis++) {
    for (var side = -1; side <= 1; side += 2) {
      var neighbour = cell;
      neighbour[axis] += side;
      if (any(neighbour < vec3i(0)) || any(neighbour >= vec3i(cloud.cells)) || majorantOf(cloud, neighbour) <= 0.0) {
        return true;
      }
    }
  }
  return false;
}
`;

/**
 * Draws the debug view over black, after the author's debug renders: the occupied majorant cells as
 * translucent boxes with bright edges, and the cloud's spheres as translucent shaded spheres
 * (camera-facing discs). Both are blended in any order with premultiplied alpha, so they need no sorting.
 */
export const debugDrawShader = /* wgsl */ `
${sceneStructs}
${debugRecords}
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> clouds: array<Cloud>;
@group(0) @binding(2) var<storage, read> cubes: array<Cube>;
@group(0) @binding(3) var<storage, read> spheres: array<Sphere>;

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
  let v = ((cell + 0.5 + local * 0.5 * CUBE_FILL) / vec3f(cloud.cells)) * 2.0 - 1.0;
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
  let alpha = (0.04 + 0.12 * line) * (0.4 + 0.6 * in.strength);
  return vec4f(vec3f(1.0, 0.97, 0.92) * lit * alpha, alpha);
}

struct SphereVertex {
  @builtin(position) position: vec4f,
  @location(0) disc: vec2f,
  @location(1) strength: f32,
  @location(2) level: f32,
  @location(3) center: vec3f,
  @location(4) radius: f32,
  @location(5) base: f32,
}

@vertex
fn sphereVertex(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> SphereVertex {
  let sphere = spheres[instance];
  var corners = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0));
  let disc = corners[vertex];
  let p = sphere.center + (frame.cameraRight * disc.x + frame.cameraUp * disc.y) * sphere.radius;
  var out: SphereVertex;
  out.position = clipOf(p);
  out.disc = disc;
  out.strength = sphere.strength;
  out.level = sphere.level;
  out.center = sphere.center;
  out.radius = sphere.radius;
  out.base = sphere.base;
  return out;
}

@fragment
fn sphereFragment(in: SphereVertex) -> @location(0) vec4f {
  let r2 = dot(in.disc, in.disc);
  if (r2 >= 1.0 || in.strength <= 0.0) {
    discard;
  }

  // The sphere's normal as seen from the camera, for a little sun shading and a brighter rim.
  let toward = sqrt(1.0 - r2);
  let normal = frame.cameraRight * in.disc.x + frame.cameraUp * in.disc.y - frame.cameraForward * toward;
  // The base cuts the sphere: hide what of its near side lies below it.
  if (in.center.y + normal.y * in.radius < in.base) {
    discard;
  }

  let lit = 0.45 + 0.55 * max(dot(normal, frame.sunDirection), 0.0);
  let rim = pow(1.0 - toward, 2.0);
  let alpha = (0.05 + 0.4 * rim) * in.strength * smoothstep(1.0, 0.94, sqrt(r2));
  return vec4f(levelColor(in.level) * lit * alpha, alpha);
}

/** The tint of a hierarchy level: orange for the towers and their domes, then yellow, green and blue for the finest puffs. */
fn levelColor(level: f32) -> vec3f {
  var colors = array<vec3f, 4>(
    vec3f(1.0, 0.62, 0.35),
    vec3f(1.0, 0.92, 0.45),
    vec3f(0.5, 1.0, 0.55),
    vec3f(0.45, 0.8, 1.0)
  );
  return colors[min(u32(level), 3u)];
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

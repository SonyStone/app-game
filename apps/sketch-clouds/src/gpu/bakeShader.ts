import { CELL_VOXELS } from '../scene/cloudShape';
import { ATLAS_CELLS } from './atlas';

/** Upper bound of outline field cells one bake reads; the shape generator stays well below it. */
export const MAX_FIELD_CELLS = 256 * 256;

/** Share of the growth time each point of a cloud takes to condense. */
export const CONDENSE_TIME = 0.4;

/** How much blotchy noise, rather than depth inside the outline, decides when a point condenses. */
export const CONDENSE_PATCHINESS = 0.6;

/** Depth of a sphere's soft skin in the bake, as a share of its radius. */
const SPHERE_SKIN = 0.3;

/** How far two spheres blend into each other in the bake, as a share of the smaller radius. */
export const SPHERE_BLEND = 0.3;

/**
 * Bakes a cloud's body into an 8-bit density volume, one voxel per `VOXEL_METERS`. Every invocation
 * computes four voxels along x and packs them into one `u32`, so the output buffer, with rows of
 * `bake.rowWords` words, can be copied straight into the cloud's block of the `r8unorm` atlas.
 *
 * The body is the smooth union of the cloud's spheres (`cloudSpheres`): their distance fields are
 * blended where they meet, over a share of the smaller radius, so creases fill in instead of
 * showing a pile of balls. The body is solid inside and fades out over a skin as deep as a share of
 * the nearest sphere's radius, so large spheres get the soft surface the view's detail noise erodes
 * into billows and small ones stay crisp puffs. A grid over the volume lists the spheres reaching
 * into each of its cells, so a voxel only tests the spheres near it.
 *
 * Billowy Worley noise of fixed size in meters then carves the surface into cauliflower, the same
 * on clouds of any size; spheres thinner than the carving break up into ragged puffs at the edges.
 *
 * While the cloud grows, the whole body is there from the start but its density condenses over time,
 * near the outline first and in the middle last (`condensed`). Thin density is what the detail
 * noise eats, so a young cloud is a spread of translucent wisps that thickens into the full cumulus.
 */
export const bakeShader = /* wgsl */ `
struct Bake {
  boxMin: vec3f,
  wall: u32,
  voxel: vec3f,
  rowWords: u32,
  size: vec3u,
  progress: f32,
  gridOrigin: vec3f,
  gridCell: f32,
  gridSize: vec3u,
  radius: f32,
  fieldOrigin: vec2f,
  fieldCell: f32,
  baseY: f32,
  fieldSize: vec2u,
  seed: f32,
  deepest: f32,
  /** Maps volume meters to the meters the spheres and field were generated in; see \`CloudShape.unstretch\`. */
  unstretch: mat3x3f,
}

@group(0) @binding(0) var<uniform> bake: Bake;
@group(0) @binding(1) var<storage, read> field: array<f32>;
@group(0) @binding(2) var<storage, read_write> voxels: array<u32>;
@group(0) @binding(3) var<storage, read> spheres: array<vec4f>;
/** Per grid cell, where its list starts in \`gridItems\`; one more entry ends the last list. */
@group(0) @binding(4) var<storage, read> gridStart: array<u32>;
@group(0) @binding(5) var<storage, read> gridItems: array<u32>;

const CONDENSE_TIME = ${CONDENSE_TIME};
const CONDENSE_PATCHINESS = ${CONDENSE_PATCHINESS};
/** Depth of a sphere's soft skin as a share of its radius. */
const SKIN = ${SPHERE_SKIN};
/** How far two spheres blend into each other, as a share of the smaller radius. */
const BLEND = ${SPHERE_BLEND};
/** Size of the large billows the noise carves, and the deepest crease it carves, in meters. */
const BILLOW = 90.0;
const CARVE = 70.0;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x * 4u >= bake.size.x || gid.y >= bake.size.y || gid.z >= bake.size.z) {
    return;
  }

  var packed = 0u;
  for (var k = 0u; k < 4u; k++) {
    let voxel = vec3u(gid.x * 4u + k, gid.y, gid.z);
    let p = bake.boxMin + (vec3f(voxel) + 0.5) * bake.voxel;
    packed |= u32(round(saturate(density(p)) * 255.0)) << (8u * k);
  }
  voxels[(gid.z * bake.size.y + gid.y) * bake.rowWords + gid.x] = packed;
}

fn density(p: vec3f) -> f32 {
  let base = smoothstep(bake.baseY, bake.baseY + max(bake.voxel.y * 2.0, bake.radius * 0.15), p.y);
  if (base <= 0.0) {
    return 0.0;
  }

  let cell = clamp(vec3i(floor((p - bake.gridOrigin) / bake.gridCell)), vec3i(0), vec3i(bake.gridSize) - 1);
  let generated = bake.unstretch * p;
  let index = (u32(cell.z) * bake.gridSize.y + u32(cell.y)) * bake.gridSize.x + u32(cell.x);
  // The skin is at least a voxel and a half deep, or the smallest puffs would show the voxel grid.
  let thinnest = max(max(bake.voxel.x, bake.voxel.y), bake.voxel.z) * 1.5;
  var distance = 1e9;
  var nearest = 0.0;
  for (var item = gridStart[index]; item < gridStart[index + 1u]; item++) {
    let sphere = spheres[gridItems[item]];
    let d = length(generated - sphere.xyz) - sphere.w;
    // Blend over a share of the smaller of the new sphere and the one the surface follows so far.
    let blend = BLEND * select(sphere.w, min(sphere.w, nearest), nearest > 0.0);
    if (d < distance) {
      nearest = sphere.w;
    }

    distance = smoothMin(distance, d, blend);
    // Deep enough inside that the carving cannot reach the surface.
    if (distance < -nearest * SKIN - CARVE) {
      break;
    }
  }

  // Worley F1 is zero at feature points, so adding it leaves round billows with creases between.
  let q = p + vec3f(bake.seed * 1700.0, bake.seed * 500.0, bake.seed * 1100.0);
  distance += CARVE * (0.65 * worley(q / BILLOW) + 0.35 * worley(q / (BILLOW * 0.42)));
  let body = smoothstep(0.0, max(nearest * SKIN, thinnest), -distance);
  if (body <= 0.0) {
    return 0.0;
  }

  let planar = select(generated.xz, generated.xy, bake.wall != 0u);
  return body * base * condensed(generated, fieldAt(planar));
}

/** Polynomial smooth minimum of two distances, rounding the crease between them over \`k\`. */
fn smoothMin(a: f32, b: f32, k: f32) -> f32 {
  let h = max(k - abs(a - b), 0.0) / max(k, 1e-6);
  return min(a, b) - h * h * k * 0.25;
}

/**
 * How far the cloud has condensed at \`p\`, \`distance\` from the outline, in [0, 1]. Each point
 * condenses over the last \`CONDENSE_TIME\` of the growth; its start mixes how deep inside it lies
 * with blotchy noise, so the outline condenses first but in patches with clear gaps between them.
 */
fn condensed(p: vec3f, distance: f32) -> f32 {
  if (bake.progress >= 1.0) {
    return 1.0;
  }

  let q = p / bake.radius + vec3f(bake.seed * 7.0, bake.seed * 13.0, bake.seed * 3.0);
  let blotches = 0.6 * worley(q * 0.6) + 0.4 * worley(q * 1.5);
  let order = mix(saturate(distance / bake.deepest), saturate(blotches), CONDENSE_PATCHINESS);
  let start = (1.0 - CONDENSE_TIME) * order;
  return smoothstep(0.0, 1.0, (bake.progress - start) / CONDENSE_TIME);
}

/** The field's distance at plane point \`a\`, bilinear between cells. */
fn fieldAt(a: vec2f) -> f32 {
  let x = (a - bake.fieldOrigin) / bake.fieldCell;
  let cell = vec2i(floor(x));
  let f = x - vec2f(cell);
  let bottom = mix(cellDistance(cell), cellDistance(cell + vec2i(1, 0)), f.x);
  let top = mix(cellDistance(cell + vec2i(0, 1)), cellDistance(cell + vec2i(1, 1)), f.x);
  return mix(bottom, top, f.y);
}

fn cellDistance(cell: vec2i) -> f32 {
  let size = vec2i(bake.fieldSize);
  if (any(cell < vec2i(0)) || any(cell >= size)) {
    return 0.0;
  }

  return field[u32(cell.y * size.x + cell.x)];
}

fn worley(p: vec3f) -> f32 {
  let cell = vec3i(floor(p));
  let local = fract(p);
  var nearest = 9.0;
  for (var z = -1; z <= 1; z++) {
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let offset = vec3i(x, y, z);
        let feature = vec3f(offset) + hash3(cell + offset);
        nearest = min(nearest, length(feature - local));
      }
    }
  }
  return nearest;
}

fn hash3(p: vec3i) -> vec3f {
  var n = bitcast<vec3u>(p) * vec3u(1597334673u, 3812015801u, 2798796415u);
  n = (n.x ^ n.y ^ n.z) * vec3u(1597334673u, 3812015801u, 2798796415u);
  return vec3f(n >> vec3u(8u)) / 16777216.0;
}
`;

/**
 * Reduces a baked volume to its majorant cells: the largest density each `CELL_VOXELS`³ cell can
 * return, counting the neighbouring voxel that trilinear filtering reaches. Reads the bake's packed
 * voxel buffer and writes the cloud's cells into the majorant grid shared by the whole atlas, which
 * has one cell per atlas cell (`ATLAS_CELLS`).
 */
export const majorantShader = /* wgsl */ `
struct Block {
  size: vec3u,
  rowWords: u32,
  cellOrigin: vec3u,
  _pad0: u32,
}

@group(0) @binding(0) var<uniform> block: Block;
@group(0) @binding(1) var<storage, read> voxels: array<u32>;
@group(0) @binding(2) var<storage, read_write> majorants: array<f32>;

const CELL = ${CELL_VOXELS}i;
const ATLAS_CELLS = vec3u(${ATLAS_CELLS.join('u, ')}u);

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) cell: vec3u) {
  let size = vec3i(block.size);
  if (any(vec3i(cell) * CELL >= size)) {
    return;
  }

  let first = vec3i(cell) * CELL - 1;
  var largest = 0u;
  for (var z = max(first.z, 0); z <= min(first.z + CELL + 1, size.z - 1); z++) {
    for (var y = max(first.y, 0); y <= min(first.y + CELL + 1, size.y - 1); y++) {
      for (var x = max(first.x, 0); x <= min(first.x + CELL + 1, size.x - 1); x++) {
        let word = voxels[(u32(z) * block.size.y + u32(y)) * block.rowWords + u32(x) / 4u];
        largest = max(largest, (word >> (8u * (u32(x) % 4u))) & 255u);
      }
    }
  }
  let at = block.cellOrigin + cell;
  majorants[(at.z * ATLAS_CELLS.y + at.y) * ATLAS_CELLS.x + at.x] = f32(largest) / 255.0;
}
`;

/**
 * Halves a packed 8-bit volume (four voxels per word) by averaging 2×2×2 voxels. Each invocation
 * writes one word: four voxels of the smaller level, whose size is `level.size`.
 */
export const downsampleShader = /* wgsl */ `
struct Level {
  size: vec3u,
  rowWords: u32,
  sourceRowWords: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
}

@group(0) @binding(0) var<uniform> level: Level;
@group(0) @binding(1) var<storage, read> source: array<u32>;
@group(0) @binding(2) var<storage, read_write> halved: array<u32>;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x * 4u >= level.size.x || gid.y >= level.size.y || gid.z >= level.size.z) {
    return;
  }

  var packed = 0u;
  for (var k = 0u; k < 4u; k++) {
    let at = vec3u(gid.x * 4u + k, gid.y, gid.z) * 2u;
    var sum = 0u;
    for (var corner = 0u; corner < 8u; corner++) {
      let p = at + vec3u(corner & 1u, (corner >> 1u) & 1u, corner >> 2u);
      let word = source[(p.z * level.size.y * 2u + p.y) * level.sourceRowWords + p.x / 4u];
      sum += (word >> (8u * (p.x % 4u))) & 255u;
    }
    packed |= ((sum + 4u) / 8u) << (8u * k);
  }
  halved[(gid.z * level.size.y + gid.y) * level.rowWords + gid.x] = packed;
}
`;

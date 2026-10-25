/** Edge length of one cloud's density volume in voxels. */
export const VOLUME_RESOLUTION = 128;

/** Upper bound of puffs one bake reads; matches the shape generator's budget with headroom. */
export const MAX_BAKE_PUFFS = 4096;

/**
 * Bakes a cloud's puffs into an 8-bit density volume. Every invocation computes four voxels along x
 * and packs them into one `u32`, so the output buffer can be copied straight into an `r8unorm`
 * texture (256-byte rows, half of each row unused). A workgroup first collects the puffs that reach
 * its 16×4×4 voxel tile, so a voxel only blends its neighbours instead of the whole cloud.
 */
export const bakeShader = /* wgsl */ `
struct Bake {
  boxMin: vec3f,
  puffCount: u32,
  boxSize: vec3f,
  radius: f32,
  baseY: f32,
  seed: f32,
  edge: f32,
  noiseAmplitude: f32,
}

@group(0) @binding(0) var<uniform> bake: Bake;
@group(0) @binding(1) var<storage, read> puffs: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> voxels: array<u32>;

const RES = ${VOLUME_RESOLUTION}u;
const ROW_WORDS = 64u;
const TILE = vec3u(16u, 4u, 4u);
const MAX_LOCAL = 512u;

var<workgroup> localPuffs: array<u32, MAX_LOCAL>;
var<workgroup> localCount: atomic<u32>;

@compute @workgroup_size(4, 4, 4)
fn main(
  @builtin(global_invocation_id) gid: vec3u,
  @builtin(local_invocation_index) lane: u32,
  @builtin(workgroup_id) group: vec3u
) {
  if (lane == 0u) {
    atomicStore(&localCount, 0u);
  }
  workgroupBarrier();

  let voxelSize = bake.boxSize / f32(RES);
  let tileMin = bake.boxMin + vec3f(group * TILE) * voxelSize;
  let tileMax = tileMin + vec3f(TILE) * voxelSize;
  let reach = bake.radius * 0.6 + bake.noiseAmplitude + bake.edge;
  for (var i = lane; i < bake.puffCount; i += 64u) {
    let puff = puffs[i];
    if (distance(clamp(puff.xyz, tileMin, tileMax), puff.xyz) - puff.w < reach) {
      let slot = atomicAdd(&localCount, 1u);
      if (slot < MAX_LOCAL) {
        localPuffs[slot] = i;
      }
    }
  }
  workgroupBarrier();
  let count = atomicLoad(&localCount);

  var packed = 0u;
  for (var k = 0u; k < 4u; k++) {
    let voxel = vec3u(gid.x * 4u + k, gid.y, gid.z);
    let p = bake.boxMin + (vec3f(voxel) + 0.5) * voxelSize;
    let d = density(p, count);
    packed |= u32(round(saturate(d) * 255.0)) << (8u * k);
  }
  voxels[(gid.z * RES + gid.y) * ROW_WORDS + gid.x] = packed;
}

fn density(p: vec3f, count: u32) -> f32 {
  var sdf = 1e9;
  if (count <= MAX_LOCAL) {
    for (var i = 0u; i < count; i++) {
      sdf = blend(sdf, puffs[localPuffs[i]], p);
    }
  } else {
    for (var i = 0u; i < bake.puffCount; i++) {
      sdf = blend(sdf, puffs[i], p);
    }
  }

  if (sdf > bake.noiseAmplitude + bake.edge) {
    return 0.0;
  }

  // Worley F1 is smallest at feature points, so adding it raises round bumps between cell borders.
  let q = p / bake.radius + vec3f(bake.seed * 17.0, bake.seed * 5.0, bake.seed * 11.0);
  let billows = 0.6 * worley(q * 3.0) + 0.4 * worley(q * 7.0);
  sdf += bake.noiseAmplitude * (billows - 0.45);

  let base = smoothstep(bake.baseY, bake.baseY + bake.radius * 0.08, p.y);
  return smoothstep(0.0, bake.edge, -sdf) * base;
}

/** Polynomial smooth union with the puff; the blend width grows with the puff. */
fn blend(sdf: f32, puff: vec4f, p: vec3f) -> f32 {
  let d = length(p - puff.xyz) - puff.w;
  let k = puff.w * 0.22;
  let h = max(k - abs(sdf - d), 0.0) / k;
  return min(sdf, d) - h * h * k * 0.25;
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

/** Majorant cells per volume axis; each covers 8³ voxels. */
export const MAJORANT_GRID = 16;

/**
 * Reduces a baked volume to its majorant grid: the largest density each cell can return, counting
 * the neighbouring voxel that trilinear filtering reaches. Reads the bake's packed voxel buffer and
 * writes the slot's cells into the shared majorant buffer.
 */
export const majorantShader = /* wgsl */ `
@group(0) @binding(0) var<uniform> slot: u32;
@group(0) @binding(1) var<storage, read> voxels: array<u32>;
@group(0) @binding(2) var<storage, read_write> majorants: array<f32>;

const RES = ${VOLUME_RESOLUTION}i;
const GRID = ${MAJORANT_GRID}u;
const CELL = ${VOLUME_RESOLUTION / MAJORANT_GRID}i;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) cell: vec3u) {
  let first = vec3i(cell) * CELL - 1;
  var largest = 0u;
  for (var z = max(first.z, 0); z <= min(first.z + CELL + 1, RES - 1); z++) {
    for (var y = max(first.y, 0); y <= min(first.y + CELL + 1, RES - 1); y++) {
      for (var x = max(first.x, 0); x <= min(first.x + CELL + 1, RES - 1); x++) {
        let word = voxels[(u32(z) * u32(RES) + u32(y)) * 64u + u32(x) / 4u];
        largest = max(largest, (word >> (8u * (u32(x) % 4u))) & 255u);
      }
    }
  }
  majorants[slot * GRID * GRID * GRID + (cell.z * GRID + cell.y) * GRID + cell.x] = f32(largest) / 255.0;
}
`;

/** Mip levels below the full volume baked for every slot; level 2 is the blur the view reads for crevices. */
export const DENSITY_MIPS = 3;

/**
 * Halves a packed 8-bit volume (256-byte rows, four voxels per word) by averaging 2×2×2 voxels.
 * Each invocation writes one word: four voxels of the smaller level.
 */
export const downsampleShader = /* wgsl */ `
@group(0) @binding(0) var<uniform> size: vec4u;
@group(0) @binding(1) var<storage, read> source: array<u32>;
@group(0) @binding(2) var<storage, read_write> halved: array<u32>;

const ROW_WORDS = 64u;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let res = size.x;
  if (gid.x * 4u >= res || gid.y >= res || gid.z >= res) {
    return;
  }

  var packed = 0u;
  for (var k = 0u; k < 4u; k++) {
    let at = vec3u(gid.x * 4u + k, gid.y, gid.z) * 2u;
    var sum = 0u;
    for (var corner = 0u; corner < 8u; corner++) {
      let p = at + vec3u(corner & 1u, (corner >> 1u) & 1u, corner >> 2u);
      let word = source[(p.z * res * 2u + p.y) * ROW_WORDS + p.x / 4u];
      sum += (word >> (8u * (p.x % 4u))) & 255u;
    }
    packed |= ((sum + 4u) / 8u) << (8u * k);
  }
  halved[(gid.z * res + gid.y) * ROW_WORDS + gid.x] = packed;
}
`;

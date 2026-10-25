import { cloudThicknessWgsl, RIM_BITE } from '../scene/cloudShape';

/** Edge length of one cloud's density volume in voxels. */
export const VOLUME_RESOLUTION = 128;

/** Upper bound of outline field cells one bake reads; the shape generator stays well below it. */
export const MAX_FIELD_CELLS = 256 * 256;

/** The second, finer octave of a cloud's lobes has cells this many times smaller than the first. */
export const LOBE_OCTAVE = 2.3;

/**
 * WGSL for the Worley noise that carves a cloud's lobes, shared with the debug view so it can show
 * the lobes where the bake puts them: every Worley feature point is the center of one lobe.
 */
export const lobeNoiseWgsl = /* wgsl */ `
const LOBE_OCTAVE = ${LOBE_OCTAVE};

/** The lobes' Worley space at \`p\`, a point in lobe radii from the volume center; \`seed\` in [0, 1) shifts it per cloud. */
fn lobeSpace(p: vec3f, seed: f32) -> vec3f {
  return p + seed * vec3f(17.0, 5.0, 11.0);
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

/** The feature point of a Worley cell, as an offset in [0, 1)³ from its corner. */
fn hash3(p: vec3i) -> vec3f {
  var n = bitcast<vec3u>(p) * vec3u(1597334673u, 3812015801u, 2798796415u);
  n = (n.x ^ n.y ^ n.z) * vec3u(1597334673u, 3812015801u, 2798796415u);
  return vec3f(n >> vec3u(8u)) / 16777216.0;
}
`;

/**
 * Bakes a cloud's body into an 8-bit density volume. Every invocation computes four voxels along x
 * and packs them into one `u32`, so the output buffer can be copied straight into an `r8unorm`
 * texture (256-byte rows, half of each row unused).
 *
 * The body is the outline field inflated by `cloudThickness`, with Worley lobes carved into it and a
 * soft surface that the view's detail noise erodes further. While the cloud grows, the whole body is
 * there from the start but its density condenses over time, near the outline first and in the
 * middle last (`condensed`). Thin density is what the detail noise eats, so a young cloud is a
 * spread of translucent wisps that thickens into the full cumulus.
 */
export const bakeShader = /* wgsl */ `
struct Bake {
  boxMin: vec3f,
  wall: u32,
  boxSize: vec3f,
  radius: f32,
  fieldOrigin: vec2f,
  fieldCell: f32,
  progress: f32,
  fieldSize: vec2u,
  baseY: f32,
  seed: f32,
  profileRadius: f32,
  band: f32,
  lobes: f32,
  deepest: f32,
  peak: f32,
}

@group(0) @binding(0) var<uniform> bake: Bake;
@group(0) @binding(1) var<storage, read> field: array<f32>;
@group(0) @binding(2) var<storage, read_write> voxels: array<u32>;

const RES = ${VOLUME_RESOLUTION}u;
const ROW_WORDS = 64u;
/** Share of the growth time each point takes to condense. */
const CONDENSE_TIME = 0.4;
/** How much blotchy noise, rather than depth inside the outline, decides when a point condenses. */
const CONDENSE_PATCHINESS = 0.6;
/** Spacing of the towers, in profile radii. */
const TOWER_SIZE = 1.3;

${cloudThicknessWgsl}
${lobeNoiseWgsl}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let voxelSize = bake.boxSize / f32(RES);
  var packed = 0u;
  for (var k = 0u; k < 4u; k++) {
    let voxel = vec3u(gid.x * 4u + k, gid.y, gid.z);
    let p = bake.boxMin + (vec3f(voxel) + 0.5) * voxelSize;
    packed |= u32(round(saturate(density(p)) * 255.0)) << (8u * k);
  }
  voxels[(gid.z * RES + gid.y) * ROW_WORDS + gid.x] = packed;
}

fn density(p: vec3f) -> f32 {
  let wall = bake.wall != 0u;
  let planar = select(p.xz, p.xy, wall);
  // The rim frays: noise eats into the outline by up to a lobe and a half, unevenly, so the edge
  // breaks into separate puffs and the cloud stays a little inside the drawn line.
  // The fray varies along all three axes, so the cloud's sides are lumpy rather than straight walls.
  let fray = worley(p / bake.radius * 0.8 + vec3f(bake.seed * 31.0));
  let outline = fieldAt(planar);
  let distance = outline - bake.radius * (${RIM_BITE} + 1.3 * fray);
  // Towers: the body rises to full thickness around scattered centers and sinks to half between them.
  let towers = 1.0 - worley(vec3f(planar / (bake.profileRadius * TOWER_SIZE), bake.seed * 23.0));
  let thickness = cloudThickness(distance, bake.profileRadius, bake.peak) * mix(0.5, 1.0, smoothstep(0.1, 0.8, towers));
  var inside = select(thickness - (p.y - bake.baseY), thickness - abs(p.z), wall);
  if (distance <= 0.0 || inside <= 0.0) {
    return 0.0;
  }

  // Worley F1 is zero at feature points, so subtracting it leaves round lobes with creases between.
  let q = lobeSpace(p / bake.radius, bake.seed);
  inside -= bake.lobes * (0.7 * worley(q) + 0.3 * worley(q * LOBE_OCTAVE));
  let base = smoothstep(bake.baseY, bake.baseY + bake.radius * 0.15, p.y);
  // The dome rises steeply at the rim, so the rim also fades in over half a lobe: a cut that sharp
  // would show the voxel grid, a ramp gives the detail noise room to break it into puffs.
  let rim = smoothstep(0.0, bake.radius * 0.5, distance);
  return smoothstep(0.0, bake.band, inside) * base * rim * condensed(p, outline);
}

/**
 * How far the cloud has condensed at \`p\`, \`distance\` from the outline, in [0, 1]. Each point
 * condenses over the last \`CONDENSE_TIME\` of the growth; its start mixes how deep inside it lies
 * with blotchy noise, so the outline condenses first but in patches with clear gaps between them.
 */
fn condensed(p: vec3f, distance: f32) -> f32 {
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

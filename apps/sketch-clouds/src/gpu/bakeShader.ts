import {
  BODY_BLEND,
  CELL_VOXELS,
  CLIP_SOFTNESS,
  HEAD_BLEND,
  HEIGHT_LIMIT,
  OFF_GRID,
  WARP_LIMIT
} from '../scene/cloudShape';
import { ATLAS_CELLS } from './atlas';

/*
 * How a cloud is baked from its shape (`CloudShape`), after Houdini's cloud tools and Nubis: the
 * spheres are only a coarse support, and the cloud appears when the whole field is deformed and
 * displaced at the scale of the support itself.
 *
 * 1. `supportShader`: the signed distance to the support per voxel. The body's spheres blend thickly
 *    into one mass, the heads thinly into it so creases stay between them; the whole field is sampled
 *    through a smooth warp, and the outline, unwarped, clips it softly so the silhouette follows the
 *    stroke. A second field blends every sphere thickly: its normals guide the billows.
 * 2. `billowShader`: the surface moves along the smooth field's normal by a swell and two octaves of
 *    Alligator lobes, sampled at each voxel's rest position on the smooth surface, so lobes stay
 *    attached and fine ones lie across the creases between heads. Lobes are coarse on the tops of the
 *    upper cloud, fine on its sides, low down and in creases, calm on the underside and near the base.
 * 3. `densityShader`: density rises over a broad band below the surface; the lower shell is pushed
 *    sideways into wisps and the flat base is cut unevenly. This pass alone runs on every frame of a
 *    growing cloud, which condenses from the outline inward.
 *
 * The bake clamps the warp and the billows' lift (`WARP_LIMIT`, `HEIGHT_LIMIT`), so the volume needs
 * to reach only `SURFACE_REACH` past the spheres, and every pass that widens the cloud runs before its
 * majorants and light are computed.
 */

/** Upper bound of outline field cells one bake reads; the shape generator stays well below it. */
export const MAX_FIELD_CELLS = 320 * 320;

/** Share of the growth time each point of a cloud takes to condense. */
export const CONDENSE_TIME = 0.4;

/** How much blotchy noise, rather than depth inside the outline, decides when a point condenses. */
export const CONDENSE_PATCHINESS = 0.6;

/** Size of the blotches a growing cloud condenses in, in meters. */
const BLOTCH = 110;

/** The support's distance is clamped this deep inside and this far outside, in meters: deeper and farther never matter. */
const SUPPORT_DEEP = 180;
export const SUPPORT_BAND = HEIGHT_LIMIT + 30;

/** Wavelength of the warp of the whole field, in meters; it moves points by up to `WARP_LIMIT`. */
const WARP_WAVELENGTH = 380;

/** The billows' smooth swell, without creases: cell size and amplitude in meters. */
const SWELL = { scale: 260, amplitude: 40 };

/**
 * The billows' two octaves of Alligator lobes: cell size in meters, and amplitude in meters where
 * lobes are fine and where they are coarse (see `COARSE_REGION`). The coarse octave dominates on tops,
 * the fine one on sides.
 */
const COARSE_LOBES = { scale: 110, amplitude: [26, 38] };
const FINE_LOBES = { scale: 48, amplitude: [20, 12] };

/**
 * Lobes turn coarse on up-facing surfaces of the upper cloud outside creases (where the sharp support
 * lies deeper than `CREASE_DEPTH` meters below the smooth one), plus a slow noise of this wavelength,
 * in meters, so some regions have large lobes and others small ones.
 */
const COARSE_REGION = 500;
const CREASE_DEPTH = 40;

/** Below this height above the base, in meters, the billows fade, so the base stays flat. */
const BASE_CALM = 100;

/**
 * Lobes lift by Alligator noise a through t·(2 − t) with t = a / `ALLIGATOR_TOP`, clamped: round caps
 * with V-shaped creases of finite slope between them, not slits. The mean of that and the spread
 * from the mean to its 95th percentile center the lift, so it runs from about −0.7 to `LIFT_PEAK`.
 */
const ALLIGATOR_TOP = 0.6;
const ALLIGATOR_MEAN = 0.4;
const ALLIGATOR_SPREAD = 0.57;
const LIFT_PEAK = 1.05;

/** Each lobe octave's lattice is bent by this many of its cells, so the creases between lobes curve. */
const CREASE_BEND = 0.35;

/** Axes the billow octaves turn their noise about, so their lattices do not line up. */
const OCTAVE_AXES: [number, number, number][] = [
  [0.58, 0.58, 0.58],
  [-0.41, 0.82, 0.41],
  [0.71, 0, -0.71]
];

/** Share of the billows' lift left on the underside, where the surface faces down. */
const UNDERSIDE = 0.35;

/** Depth over which density rises from the surface to full, in meters. */
const PROFILE = 80;

/** Density is depth over `PROFILE` to this power, so it rises fast at the surface and slowly inside. */
const PROFILE_POWER = 0.4;

/** Wisps in the lower shell: horizontal push, noise size, how high above the base and how deep inside they reach, in meters. */
const WISP_AMPLITUDE = 30;
const WISP_SCALE = 70;
const WISP_HEIGHT = 220;
const WISP_SHELL = 60;

/** How unevenly the base is cut and how fast density rises above the cut, in meters. */
const BASE_CUT = 45;
const BASE_RAMP = 20;

/** WGSL shared by the shape passes: the bake parameters in binding 0, voxel addressing and noise. */
const bakeCommon = /* wgsl */ `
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
  _pad0: u32,
  fieldOrigin: vec2f,
  fieldCell: f32,
  baseY: f32,
  fieldSize: vec2u,
  seed: f32,
  deepest: f32,
  /** Maps volume meters to the meters the spheres and field were generated in; see \`CloudShape.unstretch\`. */
  unstretch: mat3x3f,
  /** Height of the cloud's top in volume meters; the base is \`baseY\`. */
  top: f32,
}

@group(0) @binding(0) var<uniform> bake: Bake;

const SUPPORT_DEEP = ${SUPPORT_DEEP}.0;
const SUPPORT_BAND = ${SUPPORT_BAND}.0;

fn positionOf(voxel: vec3u) -> vec3f {
  return bake.boxMin + (vec3f(voxel) + 0.5) * bake.voxel;
}

fn indexOf(voxel: vec3u) -> u32 {
  return (voxel.z * bake.size.y + voxel.y) * bake.size.x + voxel.x;
}

fn seedOffset() -> vec3f {
  return vec3f(bake.seed * 97.0, bake.seed * 61.0, bake.seed * 23.0);
}

/** Perlin gradient noise in about [-1, 1]; \`salt\` picks an independent copy. */
fn gradientNoise(p: vec3f, salt: i32) -> f32 {
  let i = vec3i(floor(p));
  let f = p - floor(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  var n: array<f32, 8>;
  for (var c = 0; c < 8; c++) {
    let o = vec3i(c & 1, (c >> 1) & 1, c >> 2);
    let g = hash3(i + o + vec3i(salt * 1031, salt * 577, salt * 211)) * 2.0 - 1.0;
    n[c] = dot(g, f - vec3f(o));
  }
  let x00 = mix(n[0], n[1], u.x);
  let x10 = mix(n[2], n[3], u.x);
  let x01 = mix(n[4], n[5], u.x);
  let x11 = mix(n[6], n[7], u.x);
  return mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z) * 1.6;
}

/**
 * Alligator noise (SideFX): every cell holds a feature point with a random weight whose smooth kernel
 * reaches one cell; the result is the largest kernel minus the second largest, so lobes of uneven
 * height meet in sharp creases.
 */
fn alligator(p: vec3f) -> f32 {
  let cell = vec3i(floor(p));
  let local = p - floor(p);
  var first = 0.0;
  var second = 0.0;
  for (var z = -1; z <= 1; z++) {
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let offset = vec3i(x, y, z);
        let h = hash4(cell + offset);
        let d = length(vec3f(offset) + h.xyz - local);
        if (d < 1.0) {
          let u = 1.0 - d;
          let c = h.w * u * u * (3.0 - 2.0 * u);
          if (c > first) {
            second = first;
            first = c;
          } else if (c > second) {
            second = c;
          }
        }
      }
    }
  }
  return first - second;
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

/** Four uniform numbers per cell (Jarzynski and Olano's pcg4d). */
fn hash4(p: vec3i) -> vec4f {
  var v = vec4u(bitcast<vec3u>(p), 0x9e3779b9u) * 1664525u + 1013904223u;
  v.x += v.y * v.w;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  v.w += v.y * v.z;
  v ^= v >> vec4u(16u);
  v.x += v.y * v.w;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  v.w += v.y * v.z;
  return vec4f(v >> vec4u(8u)) / 16777216.0;
}

/** Polynomial smooth minimum of two distances, rounding the crease between them over \`k\`. */
fn smoothMin(a: f32, b: f32, k: f32) -> f32 {
  let h = max(k - abs(a - b), 0.0) / max(k, 1e-6);
  return min(a, b) - h * h * k * 0.25;
}
`;

/** WGSL reading the signed outline field (`OutlineField.signed`) in binding 1. */
const outlineCode = /* wgsl */ `
@group(0) @binding(1) var<storage, read> field: array<f32>;

/** The outline's signed distance at plane point \`a\`, positive inside, bilinear between cells. */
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
    return ${OFF_GRID}.0;
  }

  return field[u32(cell.y * size.x + cell.x)];
}

/** The outline's signed distance at volume point \`p\`, in the plane the stroke was drawn on. */
fn outlineAt(p: vec3f) -> f32 {
  let generated = bake.unstretch * p;
  return fieldAt(select(generated.xz, generated.xy, bake.wall != 0u));
}
`;

/**
 * The first shape pass: the cloud's support as clamped signed distances per voxel, one float each,
 * into `shape` (sharp: heads blended thinly into the thickly blended body, so creases stay between
 * them) and `blended` (every sphere blended thickly, for the billows' normals). Spheres are sampled
 * through a warp of the whole field; the outline, not warped, clips both softly, so the silhouette
 * keeps following the stroke. `supportDistance` computes the same field on the CPU, without the warp.
 */
export const supportShader = /* wgsl */ `
${bakeCommon}
${outlineCode}
@group(0) @binding(2) var<storage, read_write> shape: array<f32>;
@group(0) @binding(3) var<storage, read_write> blended: array<f32>;
@group(0) @binding(4) var<storage, read> spheres: array<vec4f>;
/** Per grid cell, where its list starts in \`gridItems\`; one more entry ends the last list. */
@group(0) @binding(5) var<storage, read> gridStart: array<u32>;
@group(0) @binding(6) var<storage, read> gridItems: array<u32>;
/** Per sphere, 1 for a head and 0 for the body; see \`CloudShape.heads\`. */
@group(0) @binding(7) var<storage, read> heads: array<u32>;

const BODY_BLEND = ${BODY_BLEND};
const HEAD_BLEND = ${HEAD_BLEND};
const WARP_LIMIT = ${WARP_LIMIT}.0;
const WARP_WAVELENGTH = ${WARP_WAVELENGTH}.0;
const CLIP_SOFTNESS = ${CLIP_SOFTNESS}.0;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) voxel: vec3u) {
  if (any(voxel >= bake.size)) {
    return;
  }

  let p = positionOf(voxel);
  let outline = outlineAt(p);
  let support = supportDistance(p + warp(p));
  let index = indexOf(voxel);
  shape[index] = clamp(-smoothMin(-support.x, outline, CLIP_SOFTNESS), -SUPPORT_DEEP, SUPPORT_BAND);
  blended[index] = clamp(-smoothMin(-support.y, outline, CLIP_SOFTNESS), -SUPPORT_DEEP, SUPPORT_BAND);
}

/** A smooth displacement of at most \`WARP_LIMIT\` meters, in two octaves. */
fn warp(p: vec3f) -> vec3f {
  let q = p / WARP_WAVELENGTH + seedOffset();
  let coarse = vec3f(gradientNoise(q, 1), gradientNoise(q, 2), gradientNoise(q, 3));
  let r = q * 2.03 + 5.2;
  let fine = vec3f(gradientNoise(r, 4), gradientNoise(r, 5), gradientNoise(r, 6));
  let w = (coarse + 0.5 * fine) * (WARP_LIMIT / 1.5);
  return w * min(1.0, WARP_LIMIT / max(length(w), 1e-3));
}

/**
 * Signed distances to the support near \`p\`, in meters: x with the heads blended thinly into the
 * thick blend of the body, y with every sphere blended thickly. Each blend reaches over a share of the
 * smaller of the new sphere and the one its surface follows so far.
 */
fn supportDistance(p: vec3f) -> vec2f {
  let cell = clamp(vec3i(floor((p - bake.gridOrigin) / bake.gridCell)), vec3i(0), vec3i(bake.gridSize) - 1);
  let generated = bake.unstretch * p;
  let index = (u32(cell.z) * bake.gridSize.y + u32(cell.y)) * bake.gridSize.x + u32(cell.x);
  var body = 1e9;
  var bodyNearest = 0.0;
  var crown = 1e9;
  var crownNearest = 0.0;
  var all = 1e9;
  var allNearest = 0.0;
  for (var item = gridStart[index]; item < gridStart[index + 1u]; item++) {
    let sphere = spheres[gridItems[item]];
    let d = length(generated - sphere.xyz) - sphere.w;
    let thick = BODY_BLEND * select(sphere.w, min(sphere.w, allNearest), allNearest > 0.0);
    if (d < all) {
      allNearest = sphere.w;
    }

    all = smoothMin(all, d, thick);
    if (heads[gridItems[item]] == 0u) {
      let blend = BODY_BLEND * select(sphere.w, min(sphere.w, bodyNearest), bodyNearest > 0.0);
      if (d < body) {
        bodyNearest = sphere.w;
      }

      body = smoothMin(body, d, blend);
    } else {
      let blend = HEAD_BLEND * select(sphere.w, min(sphere.w, crownNearest), crownNearest > 0.0);
      if (d < crown) {
        crownNearest = sphere.w;
      }

      crown = smoothMin(crown, d, blend);
    }

    if (body < -SUPPORT_DEEP && all < -SUPPORT_DEEP) {
      break;
    }
  }
  return vec2f(smoothMin(body, crown, HEAD_BLEND * crownNearest), all);
}
`;

/**
 * The billows (after Houdini's Cloud Billowy Noise), from the support's `source` and `blended` fields
 * into `displaced`: every voxel near the surface moves the surface along the blended field's normal
 * by a smooth swell and two octaves of Alligator lobes, each sampled at the voxel's rest position, its
 * nearest point on the blended surface. The noise is constant along the normal, so lobes stay attached
 * to the body, and the octaves add up as one height field over the smooth surface: a fine lobe lies
 * across the crease between two heads instead of tearing along it. Lobes are coarse on up-facing
 * surfaces of the upper cloud and fine on its sides, low down and in creases, mixed by a slow noise;
 * they lift less on the underside, in creases and near the base, and never more than `HEIGHT_LIMIT`.
 * Voxels too far from the surface to matter are copied.
 */
export const billowShader = /* wgsl */ `
${bakeCommon}
@group(0) @binding(1) var<storage, read> source: array<f32>;
@group(0) @binding(2) var<storage, read> blended: array<f32>;
@group(0) @binding(3) var<storage, read_write> displaced: array<f32>;

const TOP = ${ALLIGATOR_TOP};
const MEAN = ${ALLIGATOR_MEAN};
const SPREAD = ${ALLIGATOR_SPREAD};
const PEAK = ${LIFT_PEAK};
const BEND = ${CREASE_BEND};
const UNDERSIDE = ${UNDERSIDE};
const HEIGHT_LIMIT = ${HEIGHT_LIMIT}.0;
const REACH_OUT = ${HEIGHT_LIMIT + 20}.0;
const REACH_IN = ${PROFILE + 130}.0;
const SWELL = ${SWELL.amplitude}.0;
const COARSE = vec2f(${COARSE_LOBES.amplitude.join('.0, ')}.0);
const FINE = vec2f(${FINE_LOBES.amplitude.join('.0, ')}.0);
const COARSE_REGION = ${COARSE_REGION}.0;
const CREASE_DEPTH = ${CREASE_DEPTH}.0;
const BASE_CALM = ${BASE_CALM}.0;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) voxel: vec3u) {
  if (any(voxel >= bake.size)) {
    return;
  }

  let index = indexOf(voxel);
  let s = source[index];
  if (s > REACH_OUT || s < -REACH_IN) {
    displaced[index] = s;
    return;
  }

  let gradient = vec3f(
    neighbour(voxel, vec3i(1, 0, 0)) - neighbour(voxel, vec3i(-1, 0, 0)),
    neighbour(voxel, vec3i(0, 1, 0)) - neighbour(voxel, vec3i(0, -1, 0)),
    neighbour(voxel, vec3i(0, 0, 1)) - neighbour(voxel, vec3i(0, 0, -1))
  ) / (2.0 * bake.voxel);
  let slope = length(gradient);
  if (slope < 1e-4) {
    displaced[index] = s;
    return;
  }

  let normal = gradient / slope;
  let p = positionOf(voxel);
  let rest = p - normal * (blended[index] / slope);
  let swell = ${octave('swell', SWELL.scale, 0)};
  let coarseLobes = ${octave('lift', COARSE_LOBES.scale, 1)};
  let fineLobes = ${octave('lift', FINE_LOBES.scale, 2)};

  let crease = saturate((s - blended[index]) / CREASE_DEPTH);
  let high = saturate((p.y - bake.baseY) / max(bake.top - bake.baseY, 1.0));
  let region = gradientNoise(rest / COARSE_REGION + seedOffset(), 21);
  let coarse = saturate(smoothstep(-0.2, 0.7, normal.y) * smoothstep(0.15, 0.75, high) * (1.0 - crease) + 0.45 * region);
  var height = SWELL * swell + mix(COARSE.x, COARSE.y, coarse) * coarseLobes + mix(FINE.x, FINE.y, coarse) * fineLobes;
  let up = mix(UNDERSIDE, 1.0, smoothstep(-0.6, 0.3, normal.y));
  height *= up * smoothstep(0.0, BASE_CALM, p.y - bake.baseY) * mix(1.0, 0.6, crease);
  displaced[index] = clamp(s - min(height, HEIGHT_LIMIT), -SUPPORT_DEEP, SUPPORT_BAND);
}

/** A lobe octave's lift at noise point \`q\`, about -0.7 in creases to \`PEAK\` on the tallest lobes. */
fn lift(q: vec3f, octave: i32) -> f32 {
  let r = q * 0.7 + seedOffset();
  let bent = q + seedOffset() + BEND * vec3f(gradientNoise(r, 30 + octave), gradientNoise(r, 33 + octave), gradientNoise(r, 36 + octave));
  let t = min(alligator(bent) / TOP, 1.0);
  return min((t * (2.0 - t) - MEAN) / SPREAD, PEAK);
}

/** The smooth swell at noise point \`q\` in about [-1, 1]: two octaves of gradient noise. */
fn swell(q: vec3f, octave: i32) -> f32 {
  let r = q + seedOffset();
  return (gradientNoise(r, 40 + octave) + 0.4 * gradientNoise(r * 2.1 + 1.3, 43 + octave)) / 1.2;
}

fn neighbour(voxel: vec3u, offset: vec3i) -> f32 {
  let at = clamp(vec3i(voxel) + offset, vec3i(0), vec3i(bake.size) - 1);
  return blended[indexOf(vec3u(at))];
}
`;

/**
 * WGSL calling `noise` (`swell` or `lift`) for octave `index` at the rest position, in cells of
 * `scale` meters, turned about the octave's axis in `OCTAVE_AXES`.
 */
function octave(noise: 'swell' | 'lift', scale: number, index: number) {
  const turn = rotation(OCTAVE_AXES[index], 0.9 + index * 1.3).map((value) => value.toFixed(6));
  const offset = [17.3, 41.9, 7.1].map((value) => (value * (index + 1)).toFixed(1));
  return `${noise}(mat3x3f(${turn.join(', ')}) * rest / ${scale}.0 + vec3f(${offset.join(', ')}), ${index})`;
}

/** The rotation by `angle` radians about the unit `axis`, column-major (Rodrigues). */
function rotation([x, y, z]: [number, number, number], angle: number) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  return [
    t * x * x + c,
    t * x * y + s * z,
    t * x * z - s * y,
    t * x * y - s * z,
    t * y * y + c,
    t * y * z + s * x,
    t * x * z + s * y,
    t * y * z - s * x,
    t * z * z + c
  ];
}

/**
 * The last shape pass: density from the billowed field `shape` into 8-bit voxels, four per `u32`, so
 * the output buffer, with rows of `bake.rowWords` words, copies straight into the cloud's block of the
 * `r8unorm` atlas. Density rises over `PROFILE` meters below the surface, fast at first, so the edge is
 * a broad soft band, not a skin. The lower shell is pushed sideways into wisps and the flat base is cut
 * unevenly. While the cloud grows, its density condenses over time, near the outline first
 * (`condensed`); this pass alone runs on every frame of the growth.
 */
export const densityShader = /* wgsl */ `
${bakeCommon}
${outlineCode}
@group(0) @binding(2) var<storage, read_write> voxels: array<u32>;
@group(0) @binding(3) var<storage, read> shape: array<f32>;

const CONDENSE_TIME = ${CONDENSE_TIME};
const CONDENSE_PATCHINESS = ${CONDENSE_PATCHINESS};
const BLOTCH = ${BLOTCH}.0;
const PROFILE = ${PROFILE}.0;
const PROFILE_POWER = ${PROFILE_POWER};
const WISP_AMPLITUDE = ${WISP_AMPLITUDE}.0;
const WISP_SCALE = ${WISP_SCALE}.0;
const WISP_HEIGHT = ${WISP_HEIGHT}.0;
const WISP_SHELL = ${WISP_SHELL}.0;
const BASE_CUT = ${BASE_CUT}.0;
const BASE_RAMP = ${BASE_RAMP}.0;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x * 4u >= bake.size.x || gid.y >= bake.size.y || gid.z >= bake.size.z) {
    return;
  }

  var packed = 0u;
  for (var k = 0u; k < 4u; k++) {
    packed |= u32(round(saturate(density(vec3u(gid.x * 4u + k, gid.y, gid.z))) * 255.0)) << (8u * k);
  }
  voxels[(gid.z * bake.size.y + gid.y) * bake.rowWords + gid.x] = packed;
}

fn density(voxel: vec3u) -> f32 {
  let p = positionOf(voxel);
  var s = shape[indexOf(voxel)];
  let strength = (1.0 - smoothstep(0.0, WISP_HEIGHT, p.y - bake.baseY)) * (1.0 - smoothstep(0.0, WISP_SHELL, -s));
  if (strength > 0.0) {
    s = shapeAt(p + wisp(p) * (WISP_AMPLITUDE * strength));
  }

  let profile = pow(saturate(-s / PROFILE), PROFILE_POWER);
  if (profile <= 0.0) {
    return 0.0;
  }

  let bottom = bake.baseY + BASE_CUT * cut(p);
  return profile * smoothstep(bottom, bottom + BASE_RAMP, p.y) * condensed(bake.unstretch * p, outlineAt(p));
}

/** The shape field at volume point \`p\`, trilinear between voxel centers. */
fn shapeAt(p: vec3f) -> f32 {
  let x = clamp((p - bake.boxMin) / bake.voxel - 0.5, vec3f(0.0), vec3f(bake.size - 1u));
  let c = vec3u(floor(x));
  let f = x - floor(x);
  let d = min(c + 1u, bake.size - 1u);
  let x00 = mix(shape[indexOf(c)], shape[indexOf(vec3u(d.x, c.y, c.z))], f.x);
  let x10 = mix(shape[indexOf(vec3u(c.x, d.y, c.z))], shape[indexOf(vec3u(d.x, d.y, c.z))], f.x);
  let x01 = mix(shape[indexOf(vec3u(c.x, c.y, d.z))], shape[indexOf(vec3u(d.x, c.y, d.z))], f.x);
  let x11 = mix(shape[indexOf(vec3u(c.x, d.y, d.z))], shape[indexOf(d)], f.x);
  return mix(mix(x00, x10, f.y), mix(x01, x11, f.y), f.z);
}

/** A mostly horizontal push, in about [-1.5, 1.5] per axis, streaked by noise squeezed vertically. */
fn wisp(p: vec3f) -> vec3f {
  let q = p / vec3f(WISP_SCALE, WISP_SCALE * 0.5, WISP_SCALE) + seedOffset();
  let r = q * 2.1 + 3.7;
  let coarse = vec3f(gradientNoise(q, 7), 0.25 * gradientNoise(q, 8), gradientNoise(q, 9));
  let fine = vec3f(gradientNoise(r, 10), 0.25 * gradientNoise(r, 11), gradientNoise(r, 12));
  return coarse + 0.5 * fine;
}

/** How high the base is cut at \`p\`, in [0, 1], varying only across the base. */
fn cut(p: vec3f) -> f32 {
  let q = vec3f(p.x, 0.0, p.z) + seedOffset() * 100.0;
  return saturate(0.5 + 0.5 * (gradientNoise(q / 220.0, 13) + 0.5 * gradientNoise(q / 70.0, 14)));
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

  let q = p / BLOTCH + vec3f(bake.seed * 7.0, bake.seed * 13.0, bake.seed * 3.0);
  let blotches = 0.6 * worley(q * 0.6) + 0.4 * worley(q * 1.5);
  let order = mix(saturate(distance / bake.deepest), saturate(blotches), CONDENSE_PATCHINESS);
  let start = (1.0 - CONDENSE_TIME) * order;
  return smoothstep(0.0, 1.0, (bake.progress - start) / CONDENSE_TIME);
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

import { add, addScaled, determinant, invertMat3, mulMat3, mulMat3Vec, scale, sub, type Mat3, type Vec3 } from './vec3';

/**
 * How a stroke was laid into the world: on the horizontal cloud layer seen from above, or on an
 * upright plane facing the camera, where the line traces the cloud's silhouette.
 */
export type StrokePlane = 'ground' | 'wall';

/**
 * Distance from the outline over the stroke's plane, sampled on a grid of square cells: zero outside
 * the filled area, growing toward its middle. Cell `(i, j)` holds the distance at local plane point
 * `origin + (i, j) · cell`; plane axes are local x and z for a ground cloud, local x and y for a wall.
 */
export type OutlineField = {
  columns: number;
  rows: number;
  cell: number;
  origin: [number, number];
  distances: Float32Array;
  /** The largest distance in the field: how far the middle lies from the outline. */
  deepest: number;
};

/** A filled outline grown into spheres, ready to bake into a density volume. All lengths are local meters. */
export type CloudShape = {
  plane: StrokePlane;
  field: OutlineField;
  /**
   * The spheres whose union is the cloud body, four floats each: center x, y, z and radius, the
   * largest first. See `cloudSpheres`.
   */
  spheres: Float32Array;
  /** Half size of the baked volume around the local origin, a whole number of majorant cells on every axis. */
  halfExtent: Vec3;
  /** Local height of the flat base; nothing exists below it. */
  baseY: number;
  /** Bounds of the cloud body, clipped at the base: what the selection frame shows. */
  tightMin: Vec3;
  tightMax: Vec3;
  /** Size of the cloud's typical lobes; the render's detail noise scales with it. */
  radius: number;
  seed: number;
  /**
   * Maps the volume's local meters to the meters the spheres and field were generated in: the
   * identity until a stretched cloud is settled (`stretchShape`), then the stretch's inverse.
   */
  unstretch: Mat3;
};

/** A stroke turned into a shape plus where its local origin sits in the world. */
export type StrokeCloud = { shape: CloudShape; origin: Vec3 };

/** Edge of one density voxel in meters, the same for every cloud, so clouds of any size get the same detail. */
export const VOXEL_METERS = 10;

/** Voxels along each edge of a majorant cell; a cloud's volume is a whole number of cells. */
export const CELL_VOXELS = 8;

/** Field cells along the longer side of the filled area. */
const FIELD_CELLS = 192;

/**
 * The smallest sphere, in meters: about the finest a sphere can be and still show in the voxels.
 * Bounds the recursion of surface spheres.
 */
const MIN_SPHERE = VOXEL_METERS * 2;

/** Most spheres one cloud is made of; the smallest surface spheres are dropped past it. */
const MAX_SPHERES = 8192;

/**
 * A neck of the fill narrower than twice this share of the cloud's largest sphere gets no spheres,
 * so narrow necks split a cloud.
 */
export const NECK_SHARE = 0.06;

/** Lobe size as a share of the largest sphere, for the detail noise. */
const LOBE_SHARE = 0.28;

/**
 * Fills a stroke with a cumulus made of spheres (`cloudSpheres`). The stroke is closed from its end
 * back to its start and filled; the base is flat: the cloud layer seen from above, or the lowest
 * point of the stroke on an upright plane, where the outline's bottom edge does not count as an
 * edge, so the cloud meets the base at full size and gets cut flat. An outline that encloses almost
 * no area (an open line) becomes a band `thickness` wide on each side of the line.
 *
 * @param points the stroke in world meters, already on its plane, at least two points
 * @param right the horizontal unit vector that becomes the cloud's local x axis
 * @param thickness half the width a thin line grows into, in meters
 * @param maxRadius cap on the largest sphere's radius, which bounds the cloud's height or depth
 */
export function shapeFromStroke(
  points: Vec3[],
  plane: StrokePlane,
  right: Vec3,
  thickness: number,
  seed: number,
  maxRadius = Infinity
): StrokeCloud {
  const wall = plane === 'wall';
  const depthAxis: Vec3 = [-right[2], 0, right[0]];
  // Plane coordinates: a along `right`; b up on a wall, along the depth axis on the cloud layer.
  const toPlane = (point: Vec3): [number, number] => [
    point[0] * right[0] + point[2] * right[2],
    wall ? point[1] : point[0] * depthAxis[0] + point[2] * depthAxis[2]
  ];
  const outline = points.map(toPlane);
  const baseY = wall ? Math.min(...points.map((point) => point[1])) : points[0][1];
  const field = outlineField(outline, thickness, wall ? baseY : undefined);
  const depth = wall ? points[0][0] * depthAxis[0] + points[0][2] * depthAxis[2] : 0;
  // Spheres come out in world-aligned coordinates: x along `right`, world height, z along the depth axis.
  const spheres = cloudSpheres(
    field,
    plane,
    baseY,
    depth,
    Math.max(field.cell, Math.min(field.deepest, maxRadius)),
    seed
  );

  // The local origin sits in the middle of the body's bounds; spheres and field move along with it.
  const low: Vec3 = [Infinity, Infinity, Infinity];
  const high: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < spheres.length; i += 4) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], spheres[i + axis] - spheres[i + 3]);
      high[axis] = Math.max(high[axis], spheres[i + axis] + spheres[i + 3]);
    }
  }

  low[1] = Math.max(low[1], baseY);
  const middle = scale(add(low, high), 0.5);
  for (let i = 0; i < spheres.length; i += 4) {
    spheres[i] -= middle[0];
    spheres[i + 1] -= middle[1];
    spheres[i + 2] -= middle[2];
  }

  field.origin = [field.origin[0] - middle[0], field.origin[1] - (wall ? middle[1] : middle[2])];
  const tightMax = scale(sub(high, low), 0.5);
  // The volume spans whole majorant cells, so its voxels are VOXEL_METERS on every axis.
  const halfExtent = roundToCells(tightMax);
  return {
    origin: addScaled(addScaled(scale(right, middle[0]), depthAxis, middle[2]), [0, 1, 0], middle[1]),
    shape: {
      plane,
      field,
      spheres,
      halfExtent,
      baseY: baseY - middle[1],
      tightMin: scale(tightMax, -1),
      tightMax,
      radius: Math.max(spheres[3] ?? field.cell, MIN_SPHERE) * LOBE_SHARE,
      seed,
      unstretch: [1, 0, 0, 0, 1, 0, 0, 0, 1]
    }
  };
}

/**
 * The shape seen through a linear map: `toShape` takes the new local meters to the shape's. The
 * spheres stay as generated, stretched into ellipsoids, but the volume gets new bounds in whole
 * majorant cells, so baking it again gives voxels of `VOXEL_METERS` and fine detail of the usual
 * size. The new base is the bottom of the new bounds.
 */
export function stretchShape(shape: CloudShape, toShape: Mat3): CloudShape {
  const fromShape = invertMat3(toShape);
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) =>
    mulMat3Vec(fromShape, [0, 1, 2].map((axis) => (i & (1 << axis) ? shape.tightMax : shape.tightMin)[axis]) as Vec3)
  );
  const tightMax = [0, 1, 2].map((axis) => Math.max(...corners.map((corner) => Math.abs(corner[axis])))) as Vec3;
  return {
    ...shape,
    halfExtent: roundToCells(tightMax),
    baseY: -tightMax[1],
    tightMin: scale(tightMax, -1),
    tightMax,
    radius: shape.radius * Math.cbrt(Math.abs(determinant(fromShape))),
    unstretch: mulMat3(shape.unstretch, toShape)
  };
}

/** Half extents around `tight` plus a voxel, rounded up so the volume spans whole majorant cells. */
function roundToCells(tight: Vec3) {
  const cell = VOXEL_METERS * CELL_VOXELS;
  return tight.map((half) => (Math.ceil(((half + VOXEL_METERS) * 2) / cell) * cell) / 2) as Vec3;
}

/**
 * Grows the spheres a cloud is made of, from the filled outline's distance field, in two steps:
 *
 * 1. The body: the fill is packed greedily with spheres, each about as large as its distance from
 *    the outline allows (up to `largest`), the deepest point first, until every point of the fill
 *    lies under a sphere. Smooth noise frays the edge inward and raises the spheres into towers. Spheres are huge in the middle and shrink toward the outline and along narrow
 *    parts. On the cloud layer a sphere's center sits a little above the base, so the base cuts its
 *    bottom off flat; on a wall the center lies near the stroke's plane.
 * 2. The surface: every sphere sprouts a few smaller spheres half sunk into its outside, about half
 *    its size, which breaks up the large spheres' outlines. A sprout is kept only where it sticks
 *    out of the spheres already there and stays inside the outline and above the base. The bake's
 *    noise carves the finer cauliflower into this surface.
 *
 * Returns center and radius per sphere in world-aligned meters (x along the stroke's right, world
 * height, z along the depth axis), the largest first. The same field and seed give the same spheres.
 */
export function cloudSpheres(
  field: OutlineField,
  plane: StrokePlane,
  baseY: number,
  depth: number,
  largest: number,
  seed: number
) {
  const wall = plane === 'wall';
  const random = mulberry32(seed);
  const neck = largest * NECK_SHARE;
  const spheres: number[] = [];
  const index = createSphereIndex(Math.max(largest, MIN_SPHERE * 4));
  const towers = valueNoise(largest * TOWER_SPACING, seed);
  const add = (x: number, y: number, z: number, r: number) => {
    spheres.push(x, y, z, r);
    index.insert(spheres.length / 4 - 1, x, y, z, r);
  };

  // 1. The body, deepest cells first; a cell is done once a sphere's footprint covers it. The room
  // a sphere gets is its distance from the outline less a smooth fray, so the edge wanders inward
  // instead of tracing the stroke's straight segments.
  const { columns, rows, cell, origin } = field;
  const fray = valueNoise(largest * FRAY_SPACING, seed ^ 0x5bd1e995);
  const distances = field.distances.map((distance, i) => {
    const a = origin[0] + (i % columns) * cell;
    const b = origin[1] + Math.floor(i / columns) * cell;
    return distance - largest * FRAY * fray(a, b);
  });
  const byDepth = Array.from({ length: distances.length }, (_, i) => i).sort((i, j) => distances[j] - distances[i]);
  const thick = byDepth.filter((i) => distances[i] >= Math.max(neck, MIN_SPHERE / 2));
  // A fill too thin for any sphere still gets one at its deepest point.
  const order = thick.length > 0 ? thick : byDepth.slice(0, 1);
  const covered = new Uint8Array(distances.length);
  for (const at of order) {
    if (covered[at] || spheres.length / 4 >= MAX_SPHERES / 4) {
      continue;
    }

    const a = origin[0] + (at % columns) * cell;
    const b = origin[1] + Math.floor(at / columns) * cell;
    // Sizes and heights follow smooth towers, so the top rises and falls instead of levelling into
    // a plateau, the most of many random heights; a little jitter keeps neighbours apart.
    const tower = towers(a, b);
    const r = Math.max(MIN_SPHERE, Math.min(distances[at], largest) * (0.45 + tower * 0.45 + random() * 0.1));
    if (wall) {
      add(a, b, depth + (random() - 0.5) * r * 0.3, r);
    } else {
      add(a, baseY + r * (0.05 + tower * 0.55 + random() * 0.1), b, r);
    }

    // Covering less than the whole footprint makes neighbours overlap into one body.
    const reach = r * BODY_COVER;
    const [column, row] = [at % columns, Math.floor(at / columns)];
    const span = Math.ceil(reach / cell);
    for (let j = Math.max(0, row - span); j <= Math.min(rows - 1, row + span); j++) {
      for (let i = Math.max(0, column - span); i <= Math.min(columns - 1, column + span); i++) {
        if ((i - column) ** 2 + (j - row) ** 2 <= (reach / cell) ** 2) {
          covered[j * columns + i] = 1;
        }
      }
    }
  }

  // 2. The surface, one generation of sprouts at a time so the largest come first.
  let parents = Array.from({ length: spheres.length / 4 }, (_, i) => i);
  for (let generation = 0; generation < SPROUT_GENERATIONS && parents.length > 0; generation++) {
    const sprouts: number[] = [];
    for (const parent of parents) {
      const [px, py, pz, pr] = spheres.slice(parent * 4, parent * 4 + 4);
      if (pr * SPROUT_SIZE[1] < MIN_SPHERE) {
        continue;
      }

      // Enough tries to cover the parent's outside: its area over a sprout's, about 1 / 0.47².
      const tries = SPROUT_TRIES;
      for (let k = 0; k < tries && spheres.length / 4 < MAX_SPHERES; k++) {
        const direction = sproutDirection(random);
        const r = Math.max(MIN_SPHERE, pr * (SPROUT_SIZE[0] + random() * (SPROUT_SIZE[1] - SPROUT_SIZE[0])));
        const out = pr * (0.55 + random() * 0.3);
        const x = px + direction[0] * out;
        const y = py + direction[1] * out;
        const z = pz + direction[2] * out;
        const inPlane = fieldDistance(field, x, wall ? y : z);
        if (y < baseY || inPlane < Math.max(r * 0.5, neck) || index.depth(spheres, x, y, z) > r * 0.5) {
          continue;
        }

        add(x, y, z, r);
        sprouts.push(spheres.length / 4 - 1);
      }
    }

    parents = sprouts;
  }

  return new Float32Array(spheres);
}

/** How far the edge's fray reaches inward, and how far apart its bays are, in radii of the largest sphere. */
const FRAY = 0.35;
const FRAY_SPACING = 0.6;

/** Spacing of the towers, in radii of the largest sphere. */
const TOWER_SPACING = 1.5;

/** Share of a body sphere's radius whose footprint counts as filled; the rest overlaps the next spheres. */
const BODY_COVER = 0.55;

/** Range of a surface sprout's radius as a share of its parent's. */
const SPROUT_SIZE = [0.35, 0.6] as const;

/** Generations of surface sprouts; finer detail comes from the bake's noise, or the surface turns to a pile of balls. */
const SPROUT_GENERATIONS = 1;

/** Sprouts tried per parent; most land buried in neighbours and are dropped. */
const SPROUT_TRIES = 6;

/** A direction for a surface sprout: anywhere on the sphere but hardly downward, since the base cuts a cloud flat. */
function sproutDirection(random: () => number): Vec3 {
  const y = -0.15 + random() * 1.15;
  const angle = random() * Math.PI * 2;
  const flat = Math.sqrt(Math.max(0, 1 - y * y));
  return [Math.cos(angle) * flat, y, Math.sin(angle) * flat];
}

/**
 * A uniform hash grid over sphere bounds, for asking how deep a point lies inside the spheres placed
 * so far. `cellSize` should be about the largest radius.
 */
function createSphereIndex(cellSize: number) {
  const cells = new Map<string, number[]>();
  const key = (i: number, j: number, k: number) => `${i},${j},${k}`;
  return {
    insert(sphere: number, x: number, y: number, z: number, r: number) {
      for (let i = Math.floor((x - r) / cellSize); i <= Math.floor((x + r) / cellSize); i++) {
        for (let j = Math.floor((y - r) / cellSize); j <= Math.floor((y + r) / cellSize); j++) {
          for (let k = Math.floor((z - r) / cellSize); k <= Math.floor((z + r) / cellSize); k++) {
            const list = cells.get(key(i, j, k));
            if (list) {
              list.push(sphere);
            } else {
              cells.set(key(i, j, k), [sphere]);
            }
          }
        }
      }
    },

    /** How far the point lies inside the deepest sphere covering it; negative when none covers it. */
    depth(spheres: number[], x: number, y: number, z: number) {
      let deepest = -Infinity;
      for (const sphere of cells.get(
        key(Math.floor(x / cellSize), Math.floor(y / cellSize), Math.floor(z / cellSize))
      ) ?? []) {
        const at = sphere * 4;
        deepest = Math.max(
          deepest,
          spheres[at + 3] - Math.hypot(x - spheres[at], y - spheres[at + 1], z - spheres[at + 2])
        );
      }

      return deepest;
    }
  };
}

/** Smooth 2D value noise in [0, 1] with features about `spacing` apart. */
function valueNoise(spacing: number, seed: number) {
  const lattice = (i: number, j: number) =>
    (Math.imul(Math.imul(i, 0x27d4eb2d) ^ Math.imul(j, 0x165667b1) ^ seed, 0x9e3779b1) >>> 0) / 4294967296;
  const fade = (t: number) => t * t * (3 - 2 * t);
  return (a: number, b: number) => {
    const x = a / spacing;
    const y = b / spacing;
    const i = Math.floor(x);
    const j = Math.floor(y);
    const fx = fade(x - i);
    const fy = fade(y - j);
    const bottom = lattice(i, j) + (lattice(i + 1, j) - lattice(i, j)) * fx;
    const top = lattice(i, j + 1) + (lattice(i + 1, j + 1) - lattice(i, j + 1)) * fx;
    return bottom + (top - bottom) * fy;
  };
}

/** A small seeded generator of uniform numbers in [0, 1). */
function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * How far the local point lies inside the cloud body, in meters: inside its deepest sphere and
 * above the base; negative outside. Inside a stretched shape the depth is in the generated meters. The bake's soft surface and the render's noise thin the
 * surface a little, so it is a little generous there.
 */
export function cloudDepth(shape: CloudShape, point: Vec3) {
  const { spheres } = shape;
  const [x, y, z] = mulMat3Vec(shape.unstretch, point);
  let deepest = -Infinity;
  for (let i = 0; i < spheres.length; i += 4) {
    deepest = Math.max(deepest, spheres[i + 3] - Math.hypot(x - spheres[i], y - spheres[i + 1], z - spheres[i + 2]));
  }

  return Math.min(deepest, point[1] - shape.baseY);
}

/** The field's distance at local plane point `(a, b)`, bilinear between cells and zero off the grid. */
export function fieldDistance(field: OutlineField, a: number, b: number) {
  const x = (a - field.origin[0]) / field.cell;
  const y = (b - field.origin[1]) / field.cell;
  const i = Math.floor(x);
  const j = Math.floor(y);
  const at = (column: number, row: number) =>
    column < 0 || row < 0 || column >= field.columns || row >= field.rows
      ? 0
      : field.distances[row * field.columns + column];
  const fx = x - i;
  const fy = y - j;
  const bottom = at(i, j) * (1 - fx) + at(i + 1, j) * fx;
  const top = at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx;
  return bottom * (1 - fy) + top * fy;
}

/**
 * Rasterizes the closed outline and measures every inside cell's distance to it with an exact
 * Euclidean distance transform. An outline that encloses almost no area is measured as a line
 * instead: the field is `thickness` minus the distance to the line. With `base` set, the outline
 * below that height plus a small band does not count as an edge, so the cloud keeps its full
 * thickness down to the base.
 */
export function outlineField(outline: [number, number][], thickness: number, base?: number): OutlineField {
  const closed = [...outline, outline[0]];
  const perimeter = closed
    .slice(1)
    .reduce((sum, end, i) => sum + Math.hypot(end[0] - closed[i][0], end[1] - closed[i][1]), 0);
  const encloses = Math.abs(signedArea(closed)) > perimeter * thickness * 0.6;
  const widen = encloses ? 0 : thickness;
  const as = outline.map(([a]) => a);
  const bs = outline.map(([, b]) => b);
  const [minA, maxA, minB, maxB] = [Math.min(...as), Math.max(...as), Math.min(...bs), Math.max(...bs)];
  const cell = Math.max(maxA - minA + widen * 2, maxB - minB + widen * 2, thickness) / FIELD_CELLS;
  const pad = widen + cell * 2;
  const columns = Math.ceil((maxA - minA + pad * 2) / cell) + 1;
  const rows = Math.ceil((maxB - minB + pad * 2) / cell) + 1;
  const origin: [number, number] = [minA - pad, minB - pad];
  const distances = new Float32Array(columns * rows);

  if (encloses) {
    const inside = fillPolygon(closed, columns, rows, origin, cell);
    const baseBand = (maxB - minB) * 0.06;
    const edge = new Uint8Array(columns * rows);
    for (let row = 0; row < rows; row++) {
      const below = base !== undefined && origin[1] + row * cell <= base + baseBand;
      for (let column = 0; column < columns; column++) {
        const index = row * columns + column;
        edge[index] = !inside[index] && !below ? 1 : 0;
      }
    }

    const squared = distanceTransform(edge, columns, rows);
    for (let index = 0; index < distances.length; index++) {
      // A cell next to the edge sits about half a cell from the outline itself.
      distances[index] = inside[index] ? Math.max(0, Math.sqrt(squared[index]) - 0.5) * cell : 0;
    }
  } else {
    const line = new Uint8Array(columns * rows);
    for (let i = 1; i < outline.length; i++) {
      const [a0, b0] = outline[i - 1];
      const [a1, b1] = outline[i];
      const steps = Math.max(1, Math.ceil((Math.hypot(a1 - a0, b1 - b0) / cell) * 2));
      for (let step = 0; step <= steps; step++) {
        const t = step / steps;
        const column = Math.round((a0 + (a1 - a0) * t - origin[0]) / cell);
        const row = Math.round((b0 + (b1 - b0) * t - origin[1]) / cell);
        line[row * columns + column] = 1;
      }
    }

    const squared = distanceTransform(line, columns, rows);
    for (let index = 0; index < distances.length; index++) {
      distances[index] = Math.max(0, widen - Math.sqrt(squared[index]) * cell);
    }
  }

  let deepest = 0;
  for (const distance of distances) {
    deepest = Math.max(deepest, distance);
  }

  return { columns, rows, cell, origin, distances, deepest };
}

/** Even-odd fill of a closed polygon at cell centers, one scanline per row. */
function fillPolygon(
  polygon: [number, number][],
  columns: number,
  rows: number,
  origin: [number, number],
  cell: number
) {
  const inside = new Uint8Array(columns * rows);
  for (let row = 0; row < rows; row++) {
    const b = origin[1] + row * cell;
    const crossings: number[] = [];
    for (let i = 1; i < polygon.length; i++) {
      const [a0, b0] = polygon[i - 1];
      const [a1, b1] = polygon[i];
      if (b0 > b !== b1 > b) {
        crossings.push(a0 + ((b - b0) / (b1 - b0)) * (a1 - a0));
      }
    }

    crossings.sort((x, y) => x - y);
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      const first = Math.max(0, Math.ceil((crossings[k] - origin[0]) / cell));
      const last = Math.min(columns - 1, Math.floor((crossings[k + 1] - origin[0]) / cell));
      inside.fill(1, row * columns + first, row * columns + last + 1);
    }
  }

  return inside;
}

/**
 * Squared distance in cells from every cell to the nearest marked cell (Felzenszwalb and
 * Huttenlocher): exact, in two separable passes. Without marked cells every distance is infinite.
 */
function distanceTransform(marked: Uint8Array, columns: number, rows: number) {
  const result = new Float64Array(columns * rows);
  for (let index = 0; index < result.length; index++) {
    result[index] = marked[index] ? 0 : Infinity;
  }

  const size = Math.max(columns, rows);
  const line = new Float64Array(size);
  const out = new Float64Array(size);
  const hull = new Int32Array(size);
  const bounds = new Float64Array(size + 1);
  for (let column = 0; column < columns; column++) {
    for (let row = 0; row < rows; row++) {
      line[row] = result[row * columns + column];
    }

    transformLine(line, rows, out, hull, bounds);
    for (let row = 0; row < rows; row++) {
      result[row * columns + column] = out[row];
    }
  }

  for (let row = 0; row < rows; row++) {
    line.set(result.subarray(row * columns, (row + 1) * columns));
    transformLine(line, columns, out, hull, bounds);
    result.set(out.subarray(0, columns), row * columns);
  }

  return result;
}

/** One pass of the distance transform: the lower envelope of the parabolas rooted at `values`. */
function transformLine(values: Float64Array, count: number, out: Float64Array, hull: Int32Array, bounds: Float64Array) {
  let k = -1;
  for (let q = 0; q < count; q++) {
    if (values[q] === Infinity) {
      continue;
    }

    while (k >= 0) {
      const p = hull[k];
      const s = (values[q] + q * q - (values[p] + p * p)) / (2 * q - 2 * p);
      if (s > bounds[k]) {
        k++;
        hull[k] = q;
        bounds[k] = s;
        break;
      }

      k--;
    }

    if (k < 0) {
      k = 0;
      hull[0] = q;
      bounds[0] = -Infinity;
    }
  }

  if (k < 0) {
    out.fill(Infinity, 0, count);
    return;
  }

  bounds[k + 1] = Infinity;
  let j = 0;
  for (let q = 0; q < count; q++) {
    while (bounds[j + 1] < q) {
      j++;
    }

    const p = hull[j];
    out[q] = (q - p) * (q - p) + values[p];
  }
}

/** Shoelace area of a closed polygon; the sign follows the winding. */
function signedArea(polygon: [number, number][]) {
  let area = 0;
  for (let i = 1; i < polygon.length; i++) {
    area += polygon[i - 1][0] * polygon[i][1] - polygon[i][0] * polygon[i - 1][1];
  }

  return area / 2;
}

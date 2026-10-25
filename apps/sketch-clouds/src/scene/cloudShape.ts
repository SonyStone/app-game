import { addScaled, scale, type Vec3 } from './vec3';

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

/** A filled outline ready to bake into a density volume. All lengths are local meters. */
export type CloudShape = {
  plane: StrokePlane;
  field: OutlineField;
  /** Distance from the outline beyond which the cloud stops thickening; see `cloudThickness`. */
  profileRadius: number;
  /** The thickness the cloud reaches at the profile radius, in meters. */
  peak: number;
  /** Half size of the baked volume around the local origin. */
  halfExtent: Vec3;
  /** Local height of the flat base; nothing exists below it. */
  baseY: number;
  /** Bounds of the cloud body, clipped at the base: what the selection frame shows. */
  tightMin: Vec3;
  tightMax: Vec3;
  /** Size of the largest lobes carved into the body; finer noise scales with it too. */
  radius: number;
  seed: number;
};

/** A stroke turned into a shape plus where its local origin sits in the world. */
export type StrokeCloud = { shape: CloudShape; origin: Vec3 };

/** Field cells along the longer side of the filled area. */
const FIELD_CELLS = 192;

/** Tallest cloud height above the cloud layer, in profile radii; towers reach it, troughs half. */
const GROUND_PEAK = 1.6;

/**
 * Deepest half depth of a cloud drawn upright, in profile radii. Its profile spans the whole
 * outline, so the front bulges like an inflated balloon instead of flattening into a wall.
 */
const WALL_PEAK = 0.9;

/**
 * The least the bake's frayed rim eats into the outline, in lobe radii; where the noise is high it
 * eats much more. Any part of the fill narrower than twice this vanishes, so narrow necks split a cloud.
 */
export const RIM_BITE = 0.2;

/** Lobe size as a share of the profile radius. */
const LOBE_SHARE = 0.28;

/**
 * Fills a stroke with a cumulus. The stroke is closed from its end back to its start; the cloud body
 * is the filled outline inflated by its distance field: thin at the outline and thickening toward
 * the middle (`cloudThickness`). A narrow neck stays so thin that the lobes and noise carved into the
 * body eat it away, so it splits the cloud. The base is flat: the cloud layer seen from above, or the
 * lowest point of the stroke on an upright plane, where the outline's bottom edge does not thin the
 * cloud, so it meets the base at full thickness and gets cut flat. An outline that encloses almost
 * no area (an open line) becomes a band `thickness` wide on each side of the line.
 *
 * @param points the stroke in world meters, already on its plane, at least two points
 * @param right the horizontal unit vector that becomes the cloud's local x axis
 * @param thickness half the width a thin line grows into, in meters
 * @param maxRadius cap on the profile radius, which bounds the cloud's height
 */
export function shapeFromStroke(
  points: Vec3[],
  plane: StrokePlane,
  right: Vec3,
  thickness: number,
  seed: number,
  maxRadius = Infinity
): StrokeCloud {
  const depthAxis: Vec3 = [-right[2], 0, right[0]];
  // Plane coordinates: a along `right`; b up on a wall, along the depth axis on the cloud layer.
  const toPlane = (point: Vec3): [number, number] => [
    point[0] * right[0] + point[2] * right[2],
    plane === 'wall' ? point[1] : point[0] * depthAxis[0] + point[2] * depthAxis[2]
  ];
  const outline = points.map(toPlane);
  const baseY = plane === 'ground' ? points[0][1] : Math.min(...points.map((point) => point[1]));
  const field = outlineField(outline, thickness, plane === 'wall' ? baseY : undefined);
  const wall = plane === 'wall';
  const profileRadius = Math.max(Math.min(field.deepest, wall ? maxRadius * 2 : maxRadius), field.cell);
  const radius = Math.min(profileRadius, maxRadius) * LOBE_SHARE;
  const peak = (wall ? WALL_PEAK : GROUND_PEAK) * profileRadius;

  // The local origin sits in the middle of the body's bounds; the field moves along with it.
  const [minA, maxA, minB, maxB] = filledBounds(field);
  const middleA = (minA + maxA) / 2;
  const halfA = (maxA - minA) / 2;
  const depth = plane === 'ground' ? 0 : points[0][0] * depthAxis[0] + points[0][2] * depthAxis[2];
  let origin: Vec3;
  let tightMax: Vec3;
  if (plane === 'ground') {
    const middleB = (minB + maxB) / 2;
    const flat = addScaled(scale(right, middleA), depthAxis, middleB);
    origin = [flat[0], baseY + peak / 2, flat[2]];
    tightMax = [halfA, peak / 2, (maxB - minB) / 2];
    field.origin = [field.origin[0] - middleA, field.origin[1] - middleB];
  } else {
    const middleB = (baseY + maxB) / 2;
    const flat = addScaled(scale(right, middleA), depthAxis, depth);
    origin = [flat[0], middleB, flat[2]];
    tightMax = [halfA, (maxB - baseY) / 2, peak];
    field.origin = [field.origin[0] - middleA, field.origin[1] - middleB];
  }

  const margin = Math.max(radius * 0.1, field.cell);
  return {
    origin,
    shape: {
      plane,
      field,
      profileRadius,
      peak,
      halfExtent: [tightMax[0] + margin, tightMax[1] + margin, tightMax[2] + margin],
      baseY: -tightMax[1],
      tightMin: scale(tightMax, -1),
      tightMax,
      radius,
      seed
    }
  };
}

/**
 * The cloud's greatest thickness at `distance` from the outline: its height above the base on the
 * cloud layer, its half depth on a wall. Like a dome it rises steeply at the outline and levels
 * off at the shape's peak once the distance reaches the profile radius. The bake
 * shader mirrors this curve, frays the outline and lowers the curve between towers.
 */
export function cloudThickness(shape: CloudShape, distance: number) {
  const reach = Math.min(distance, shape.profileRadius) / shape.profileRadius;
  return shape.peak * Math.sqrt(reach * (2 - reach));
}

/** WGSL for `cloudThickness`, so the bake grows the same body the picking tests against. */
export const cloudThicknessWgsl = /* wgsl */ `
fn cloudThickness(distance: f32, profileRadius: f32, peak: f32) -> f32 {
  let reach = min(distance, profileRadius) / profileRadius;
  return peak * sqrt(reach * (2.0 - reach));
}
`;

/**
 * How far the local point lies inside the smooth cloud body, in meters; negative outside. It leaves
 * out the lobes and noise carved into the body, so it is a little generous at the surface.
 */
export function cloudDepth(shape: CloudShape, point: Vec3) {
  const wall = shape.plane === 'wall';
  const distance = fieldDistance(shape.field, point[0], wall ? point[1] : point[2]);
  const thickness = cloudThickness(shape, distance);
  const inside = wall ? thickness - Math.abs(point[2]) : thickness - (point[1] - shape.baseY);
  return distance > 0 ? Math.min(inside, point[1] - shape.baseY) : -1;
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

/** Plane bounds of the cells with a positive distance, widened by half a cell. */
function filledBounds(field: OutlineField): [number, number, number, number] {
  let [minA, maxA, minB, maxB] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let row = 0; row < field.rows; row++) {
    for (let column = 0; column < field.columns; column++) {
      if (field.distances[row * field.columns + column] > 0) {
        minA = Math.min(minA, column);
        maxA = Math.max(maxA, column);
        minB = Math.min(minB, row);
        maxB = Math.max(maxB, row);
      }
    }
  }

  if (minA > maxA) {
    [minA, maxA, minB, maxB] = [0, 0, 0, 0];
  }

  const { origin, cell } = field;
  return [
    origin[0] + (minA - 0.5) * cell,
    origin[0] + (maxA + 0.5) * cell,
    origin[1] + (minB - 0.5) * cell,
    origin[1] + (maxB + 0.5) * cell
  ];
}

/** Shoelace area of a closed polygon; the sign follows the winding. */
function signedArea(polygon: [number, number][]) {
  let area = 0;
  for (let i = 1; i < polygon.length; i++) {
    area += polygon[i - 1][0] * polygon[i][1] - polygon[i][0] * polygon[i - 1][1];
  }

  return area / 2;
}

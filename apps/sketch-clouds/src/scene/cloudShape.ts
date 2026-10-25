import { add, addScaled, length, normalize, scale, sub, type Vec3 } from './vec3';

/**
 * How a stroke was laid into the world: on the horizontal cloud layer seen from above, or on an
 * upright plane facing the camera, where the line traces the top of the cloud.
 */
export type StrokePlane = 'ground' | 'wall';

/** A sphere of the cloud's implicit surface, in the cloud's local meters. */
export type Puff = { center: Vec3; radius: number };

/** The puffs of one cloud, ready to bake into a density volume. All lengths are local meters. */
export type CloudShape = {
  puffs: Puff[];
  /** Half size of the baked volume around the local origin. */
  halfExtent: Vec3;
  /** Local height of the flat base; nothing exists below it. */
  baseY: number;
  /** Bounds of the puffs, clipped at the base: what the selection frame shows. */
  tightMin: Vec3;
  tightMax: Vec3;
  /** The main puff radius, which sets the size of edges and noise. */
  radius: number;
  seed: number;
};

/** A stroke turned into a shape plus where its local origin sits in the world. */
export type StrokeCloud = { shape: CloudShape; origin: Vec3 };

/** Puff budget per cloud; the bake cost grows with it. */
const MAX_PUFFS = 4000;

/** Most main puffs one fill places before sprouting smaller ones on them. */
const MAX_FILL_PUFFS = 280;

/** Grid cells along the longer side of the stroke's bounds when measuring the fill. */
const FILL_GRID = 96;

/**
 * Fills a stroke with a cumulus. The stroke is closed from its end back to its start and the
 * enclosed area (see `packOutline` for necks and open lines) is packed with
 * spheres: each as large as its distance to the outline allows, so the biggest sit in the middle and
 * smaller ones round off the edges. Smaller puffs then sprout on their upper halves in two levels,
 * which gives the cauliflower tops. The base is flat: the cloud layer seen from above, or the lowest
 * point of the stroke on an upright plane, where the outline's bottom edge is ignored when sizing
 * puffs so they reach the base at full size and get clipped flat.
 *
 * @param points the stroke in world meters, already on its plane, at least two points
 * @param right the horizontal unit vector that becomes the cloud's local x axis
 * @param thickness half the width a thin line grows into, in meters
 * @param maxRadius cap on any puff's radius, in meters
 */
export function shapeFromStroke(
  points: Vec3[],
  plane: StrokePlane,
  right: Vec3,
  thickness: number,
  seed: number,
  maxRadius = Infinity
): StrokeCloud {
  const random = mulberry32(seed);
  const between = (min: number, max: number) => min + (max - min) * random();
  const depthAxis: Vec3 = [-right[2], 0, right[0]];
  // Plane coordinates: u along `right`; v up on a wall, along the depth axis on the cloud layer.
  const toPlane = (point: Vec3): [number, number] => [
    point[0] * right[0] + point[2] * right[2],
    plane === 'wall' ? point[1] : point[0] * depthAxis[0] + point[2] * depthAxis[2]
  ];
  const outline = resample(points, thickness * 0.25).map(({ point }) => toPlane(point));
  const lowest = Math.min(...points.map((point) => point[1]));
  const baseY = plane === 'ground' ? points[0][1] : lowest;
  const depth = plane === 'ground' ? 0 : points[0][0] * depthAxis[0] + points[0][2] * depthAxis[2];
  const fromPlane = (u: number, v: number, height: number, offset: number): Vec3 =>
    plane === 'ground'
      ? [u * right[0] + v * depthAxis[0], height, u * right[2] + v * depthAxis[2]]
      : [u * right[0] + (depth + offset) * depthAxis[0], v, u * right[2] + (depth + offset) * depthAxis[2]];

  const main = packOutline(outline, thickness, maxRadius, random, plane === 'wall' ? lowest : undefined).map(
    ({ u, v, radius }): Puff => {
      const r = radius;
      return plane === 'ground'
        ? { center: fromPlane(u, v, baseY + r * between(0.35, 0.85), 0), radius: r }
        : { center: fromPlane(u, v, 0, r * between(-0.25, 0.25)), radius: r };
    }
  );
  const sizes = main.map((puff) => puff.radius).sort((a, b) => a - b);
  const radius = Math.min(maxRadius, sizes[Math.floor(sizes.length * 0.75)] ?? thickness);

  // Puffs on the surface of the main ones, then smaller ones on those: the cauliflower. Sprouts buried
  // inside the cloud would never show, so they are dropped and the budget goes to the surface.
  const exposed = (puff: Puff) =>
    puff.center[1] + puff.radius * 0.6 > baseY && unionDistance(main, puff.center) > -puff.radius * 0.6;
  const children = main
    .flatMap((puff) => sprout(puff, Math.floor(between(9, 13)), 0.3, [0.75, 0.95], [0.4, 0.6]))
    .filter(exposed);
  const grandBudget = Math.max(0, MAX_PUFFS - main.length - children.length);
  const grandchildren = children
    .flatMap((puff) => sprout(puff, Math.floor(between(4, 7)), 0.2, [0.85, 1.0], [0.35, 0.5]))
    .filter((puff) => exposed(puff) && unionDistance(children, puff.center) > -puff.radius * 0.5)
    .slice(0, grandBudget);
  const puffs = [...main, ...children, ...grandchildren];

  return frameShape(puffs, baseY, right, radius, seed);

  /** Puffs on the surface of `parent`, biased upward by `lift`. */
  function sprout(
    parent: Puff,
    count: number,
    lift: number,
    [nearOffset, farOffset]: [number, number],
    [minRadius, maxRadius]: [number, number]
  ) {
    return Array.from({ length: count }, (): Puff => {
      const direction = normalize(add(randomUnit(random), [0, lift, 0]));
      return {
        center: addScaled(parent.center, direction, parent.radius * between(nearOffset, farOffset)),
        radius: parent.radius * between(minRadius, maxRadius)
      };
    });
  }
}

/** A disc of the 2D fill: center in plane coordinates and radius, in meters. */
type FillDisc = { u: number; v: number; radius: number };

/**
 * Packs discs into the closed outline, largest first: a disc's radius is the distance from its
 * center to the outline, and a candidate already well inside a placed disc is skipped. Discs smaller
 * than half of `thickness` are dropped, so narrow necks stay empty. An outline that encloses almost
 * no area (an open line) is first widened by `thickness`. Radii vary randomly by up to a fifth so interiors do not pack into a regular grid.
 * With `base` set, outline segments lying along that height are left out of the sizing.
 */
export function packOutline(
  outline: [number, number][],
  thickness: number,
  maxRadius: number,
  random: () => number,
  base?: number
): FillDisc[] {
  const closed = [...outline, outline[0]];
  const segments = closed.slice(1).map((end, i) => [closed[i], end] as const);
  // An outline that encloses real area fills only where it is wide: narrow necks stay empty, as in the
  // reference. A line that encloses almost nothing is widened by the thickness instead.
  const perimeter = segments.reduce((sum, [a, b]) => sum + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);
  const encloses = Math.abs(signedArea(closed)) > perimeter * thickness * 0.6;
  const widen = encloses ? 0 : thickness;
  const us = outline.map(([u]) => u);
  const vs = outline.map(([, v]) => v);
  const [minU, maxU, minV, maxV] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
  const baseBand = (maxV - minV) * 0.12;
  const sizing =
    base === undefined
      ? segments
      : segments.filter(
          ([a, b]) => !(Math.max(a[1], b[1]) - base < baseBand && Math.abs(a[1] - b[1]) < Math.abs(a[0] - b[0]) * 0.5)
        );
  const cell = Math.max(maxU - minU, maxV - minV, thickness) / FILL_GRID;

  const candidates: FillDisc[] = [];
  for (let u = minU - widen; u <= maxU + widen; u += cell) {
    for (let v = minV - widen; v <= maxV + widen; v += cell) {
      const inside = containsPoint(closed, u, v);
      const edge = nearestSegment(segments, u, v);
      if (!inside && edge >= widen) {
        continue;
      }

      const reach = inside ? (sizing.length > 0 ? nearestSegment(sizing, u, v) : edge) + widen : widen - edge;
      candidates.push({ u, v, radius: Math.min(maxRadius, reach) * (0.8 + 0.2 * random()) });
    }
  }

  candidates.sort((a, b) => b.radius - a.radius);
  const placed: FillDisc[] = [];
  for (const candidate of candidates) {
    if (candidate.radius < thickness * 0.5 || placed.length >= MAX_FILL_PUFFS) {
      break;
    }

    const covered = placed.some((disc) => Math.hypot(disc.u - candidate.u, disc.v - candidate.v) < disc.radius * 0.6);
    if (!covered) {
      placed.push(candidate);
    }
  }

  return placed;
}

/** Shoelace area of a closed polygon; the sign follows the winding. */
function signedArea(polygon: [number, number][]) {
  let area = 0;
  for (let i = 1; i < polygon.length; i++) {
    area += polygon[i - 1][0] * polygon[i][1] - polygon[i][0] * polygon[i - 1][1];
  }

  return area / 2;
}

/** Even-odd test against a closed polygon. */
function containsPoint(polygon: [number, number][], u: number, v: number) {
  let inside = false;
  for (let i = 1; i < polygon.length; i++) {
    const [au, av] = polygon[i - 1];
    const [bu, bv] = polygon[i];
    if (av > v !== bv > v && u < ((bu - au) * (v - av)) / (bv - av) + au) {
      inside = !inside;
    }
  }

  return inside;
}

/** Distance from `(u, v)` to the nearest of the segments. */
function nearestSegment(segments: (readonly [[number, number], [number, number]])[], u: number, v: number) {
  let nearest = Infinity;
  for (const [[au, av], [bu, bv]] of segments) {
    const du = bu - au;
    const dv = bv - av;
    const span = du * du + dv * dv;
    const t = span > 0 ? Math.min(1, Math.max(0, ((u - au) * du + (v - av) * dv) / span)) : 0;
    nearest = Math.min(nearest, Math.hypot(u - au - du * t, v - av - dv * t));
  }

  return nearest;
}

/** Centers the puffs in a box, rotated so local x follows `right`, and records the bounds. */
function frameShape(worldPuffs: Puff[], baseY: number, right: Vec3, radius: number, seed: number): StrokeCloud {
  const pivot = worldPuffs[0].center;
  const toLocal = (point: Vec3): Vec3 => {
    const v = sub(point, pivot);
    return [v[0] * right[0] + v[2] * right[2], v[1], -v[0] * right[2] + v[2] * right[0]];
  };

  const rotated = worldPuffs.map((puff) => ({ center: toLocal(puff.center), radius: puff.radius }));
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const { center, radius: r } of rotated) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], center[axis] - r);
      max[axis] = Math.max(max[axis], center[axis] + r);
    }
  }

  min[1] = baseY - pivot[1];
  const middle = scale(add(min, max), 0.5);
  const local = (point: Vec3) => sub(point, middle);
  // Local axes are `right`, up and their cross product, so the middle maps back to the world like this.
  const origin = add(pivot, [
    middle[0] * right[0] - middle[2] * right[2],
    middle[1],
    middle[0] * right[2] + middle[2] * right[0]
  ]);
  // The margin keeps noise bumps inside the baked volume.
  const margin = radius * 0.15;
  const tightMax = local(max);
  return {
    origin,
    shape: {
      puffs: rotated.map((puff) => ({ center: local(puff.center), radius: puff.radius })),
      halfExtent: [tightMax[0] + margin, tightMax[1] + margin, tightMax[2] + margin],
      baseY: -tightMax[1],
      tightMin: scale(tightMax, -1),
      tightMax,
      radius,
      seed
    }
  };
}

/** Distance from `point` to the union of plain spheres; negative inside. */
function unionDistance(puffs: Puff[], point: Vec3) {
  let nearest = Infinity;
  for (const { center, radius } of puffs) {
    nearest = Math.min(nearest, length(sub(point, center)) - radius);
  }

  return nearest;
}

/** Signed distance to the union of the puffs, in local meters; negative inside. */
export function puffDistance(shape: CloudShape, point: Vec3) {
  let nearest = Infinity;
  for (const { center, radius } of shape.puffs) {
    nearest = Math.min(nearest, length(sub(point, center)) - radius);
  }

  return Math.max(shape.baseY - point[1], nearest);
}

type PathPoint = { point: Vec3; distance: number };

/** Points along the polyline every `step` meters of arc length, with their arc distance. */
function resample(points: Vec3[], step: number): PathPoint[] {
  const result: PathPoint[] = [{ point: points[0], distance: 0 }];
  let travelled = 0;
  for (let i = 1; i < points.length; i++) {
    const segment = length(sub(points[i], points[i - 1]));
    travelled += segment;
    if (segment > 0) {
      result.push({ point: points[i], distance: travelled });
    }
  }

  if (step <= 0 || result.length < 2) {
    return result;
  }

  return Array.from({ length: Math.max(2, Math.ceil(travelled / step) + 1) }, (_, i) => {
    const distance = Math.min(travelled, i * step);
    return { point: samplePath(result, distance), distance };
  });
}

/** The point at arc distance `distance` along a resampled path. */
function samplePath(path: PathPoint[], distance: number): Vec3 {
  let i = 1;
  while (i < path.length - 1 && path[i].distance < distance) {
    i++;
  }

  const a = path[Math.max(0, i - 1)];
  const b = path[Math.min(path.length - 1, i)];
  const span = b.distance - a.distance;
  const t = span > 0 ? Math.min(1, Math.max(0, (distance - a.distance) / span)) : 0;
  return addScaled(a.point, sub(b.point, a.point), t);
}

function randomUnit(random: () => number): Vec3 {
  const z = random() * 2 - 1;
  const angle = random() * Math.PI * 2;
  const ring = Math.sqrt(1 - z * z);
  return [ring * Math.cos(angle), z, ring * Math.sin(angle)];
}

/** A small seeded generator so a stroke always grows the same cloud. */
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

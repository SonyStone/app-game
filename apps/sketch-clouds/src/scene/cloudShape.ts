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
const MAX_PUFFS = 1600;

/**
 * Grows a cumulus along a stroke. Large puffs follow the line, biggest in the middle; smaller puffs
 * sprout on their upper halves in two levels, which gives the cauliflower tops. The base is flat.
 *
 * @param points the stroke in world meters, already on its plane, at least two points
 * @param right the horizontal unit vector that becomes the cloud's local x axis
 * @param radius main puff radius in meters
 */
export function shapeFromStroke(
  points: Vec3[],
  plane: StrokePlane,
  right: Vec3,
  radius: number,
  seed: number
): StrokeCloud {
  const random = mulberry32(seed);
  const between = (min: number, max: number) => min + (max - min) * random();
  const path = resample(points, radius * 0.2);
  const total = path.at(-1)!.distance;
  const pointAt = (distance: number) => samplePath(path, distance);
  const lowest = Math.min(...points.map((point) => point[1]));
  const baseY = plane === 'ground' ? points[0][1] : lowest - radius * 0.35;

  const main: Puff[] = [];
  for (let distance = 0; distance <= total; ) {
    const t = total > 0 ? distance / total : 0.5;
    const r = radius * (0.5 + 0.5 * Math.sin(Math.PI * t) ** 0.6) * between(0.75, 1.2);
    const onLine = pointAt(distance);
    const center: Vec3 =
      plane === 'ground'
        ? [onLine[0], baseY + r * between(0.45, 0.7), onLine[2]]
        : [onLine[0], onLine[1] - r * 0.25, onLine[2]];
    main.push({ center, radius: r });

    // On a wall the line is the top contour: a lower puff fills shallow dips down toward the base.
    const below = center[1] - r * 0.9;
    if (plane === 'wall' && below - r * 0.4 > baseY) {
      main.push({ center: [center[0], below, center[2]], radius: r * 0.9 });
    }

    distance += Math.max(r * 0.6, radius * 0.15);
  }

  const children = main.flatMap((puff) => sprout(puff, Math.floor(between(5, 9)), 1.0, [0.65, 0.95], [0.3, 0.55]));
  const grandBudget = Math.max(0, Math.floor((MAX_PUFFS - main.length - children.length) / children.length));
  const grandchildren = children.flatMap((puff) =>
    sprout(puff, Math.min(4, grandBudget), 0.5, [0.7, 0.95], [0.3, 0.5])
  );
  const puffs = [...main, ...children, ...grandchildren].filter((puff) => puff.center[1] + puff.radius * 0.6 > baseY);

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

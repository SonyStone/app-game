import { describe, expect, it } from 'vitest';
import {
  CELL_VOXELS,
  cloudDepth,
  fieldDistance,
  HEIGHT_LIMIT,
  outlineField,
  shapeFromStroke,
  signedFieldDistance,
  SURFACE_REACH,
  supportDistance,
  VOXEL_METERS,
  type CloudShape
} from './cloudShape';
import type { Vec3 } from './vec3';

const arc = (count: number, lift: (t: number) => number): Vec3[] =>
  Array.from({ length: count }, (_, i) => {
    const t = i / (count - 1);
    return [t * 2000 - 1000, lift(t), 0];
  });

/** A 1000 m square outline, counterclockwise from the origin. */
const square: [number, number][] = [
  ...Array.from({ length: 40 }, (_, i): [number, number] => [i * 25, 0]),
  ...Array.from({ length: 40 }, (_, i): [number, number] => [1000, i * 25]),
  ...Array.from({ length: 40 }, (_, i): [number, number] => [1000 - i * 25, 1000]),
  ...Array.from({ length: 40 }, (_, i): [number, number] => [0, 1000 - i * 25])
];

/** Corners joined by straight runs of `steps` points each, as a hand would draw them. */
const polyline = (corners: [number, number][], steps = 8) =>
  corners.slice(1).flatMap(([a, b], k): [number, number][] => {
    const [a0, b0] = corners[k];
    return Array.from({ length: steps }, (_, s) => [a0 + ((a - a0) * s) / steps, b0 + ((b - b0) * s) / steps]);
  });

/** A stroke drawn from the side, in meters across and up from its base at 1500 m. */
const wall = (corners: [number, number][]): Vec3[] => polyline(corners).map(([a, b]) => [a, 1500 + b, 0]);

/** A footprint drawn from above at 1500 m, in meters across and in depth. */
const ground = (corners: [number, number][]): Vec3[] => polyline(corners).map(([a, b]) => [a, 1500, b]);

/** The M line of Azlen's f_01 frame: up over a small bump, a dip, a big bump and down, open at the bottom. */
const mLine = wall(
  [
    [0, 128],
    [22, 70],
    [40, 40],
    [62, 44],
    [86, 56],
    [110, 50],
    [150, 20],
    [190, 0],
    [222, 10],
    [240, 40],
    [248, 90],
    [250, 118]
  ].map(([x, y]): [number, number] => [(x - 125) * 5.2, (128 - y) * 5.2])
);

/** The user's case: a closed area 1.4 km wide at the top and 0.6 km at its base, 1.25 km tall. */
const wideTop = wall([
  [-320, 0],
  [-400, 200],
  [-560, 400],
  [-680, 640],
  [-680, 880],
  [-560, 1080],
  [-320, 1200],
  [0, 1260],
  [320, 1220],
  [600, 1080],
  [700, 880],
  [680, 640],
  [560, 400],
  [400, 200],
  [320, 0],
  [-320, 0]
]);

/** A footprint with a notch bitten out of its lower edge, from Azlen's close2 frame. */
const notch = ground(
  [
    [510, 300],
    [560, 290],
    [600, 300],
    [640, 295],
    [670, 320],
    [685, 370],
    [680, 410],
    [660, 435],
    [630, 440],
    [610, 420],
    [590, 438],
    [555, 440],
    [525, 420],
    [505, 380],
    [500, 340],
    [510, 300]
  ].map(([x, y]): [number, number] => [(x - 590) * 7.3, (y - 370) * 7.3])
);

/** A crescent footprint from close2, its hollow opening to the left. */
const crescent = ground(
  [
    [960, 230],
    [1010, 210],
    [1075, 210],
    [1120, 240],
    [1150, 280],
    [1185, 315],
    [1195, 360],
    [1185, 420],
    [1160, 470],
    [1110, 490],
    [1060, 480],
    [1030, 440],
    [1040, 400],
    [1080, 370],
    [1090, 330],
    [1060, 295],
    [1010, 285],
    [975, 280],
    [955, 255],
    [960, 230]
  ].map(([x, y]): [number, number] => [(x - 1075) * 7.3, (y - 350) * 7.3])
);

/** An oval footprint 2 km by 1.4 km. */
const oval = Array.from({ length: 60 }, (_, i): Vec3 => {
  const a = (i / 60) * Math.PI * 2;
  return [Math.cos(a) * 1000, 1500, Math.sin(a) * 700];
});

const grow = (points: Vec3[], plane: 'wall' | 'ground', seed = 1) =>
  shapeFromStroke(points, plane, [1, 0, 0], 60, seed, 400).shape;

/**
 * The support's silhouette on the stroke's plane, on every `step`-th cell of the outline field: a
 * cell is covered where any point along the view axis, `along` meters apart, lies inside the support
 * above the base. Also returns, per covered cell, the sphere nearest the first such point seen from
 * the front, which is the sphere that makes the surface there.
 */
function silhouette(shape: CloudShape, step: number, along = 20) {
  const { field, plane, tightMax, baseY, spheres } = shape;
  const wallPlane = plane === 'wall';
  const cells: { i: number; j: number; covered: boolean; inside: number; signed: number; nearest: number }[] = [];
  const reach = wallPlane ? tightMax[2] : tightMax[1];
  for (let j = 0; j < field.rows; j += step) {
    for (let i = 0; i < field.columns; i += step) {
      const a = field.origin[0] + i * field.cell;
      const b = field.origin[1] + j * field.cell;
      let nearest = -1;
      for (let t = reach; t >= -reach && nearest < 0; t -= along) {
        const p: Vec3 = wallPlane ? [a, b, t] : [a, t, b];
        if (p[1] > baseY && supportDistance(shape, p) < 0) {
          let best = Infinity;
          for (let k = 0; k < spheres.length; k += 4) {
            const d = Math.hypot(p[0] - spheres[k], p[1] - spheres[k + 1], p[2] - spheres[k + 2]) - spheres[k + 3];
            if (d < best) {
              best = d;
              nearest = k / 4;
            }
          }
        }
      }

      cells.push({
        i,
        j,
        covered: nearest >= 0,
        inside: fieldDistance(field, a, b),
        signed: signedFieldDistance(field, a, b),
        nearest
      });
    }
  }

  return cells;
}

/**
 * Plane points of the outline field's cells that lie outside the outline but have the fill on both
 * sides along their row or their column: the hollows of its concavities.
 */
function hollowOf({ field }: CloudShape) {
  const { columns, rows, cell, origin, distances } = field;
  const inside = (i: number, j: number) => distances[j * columns + i] > 0;
  const points: [number, number][] = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++) {
      if (inside(i, j)) {
        continue;
      }

      const along = (di: number, dj: number) => {
        for (let k = 1; i + k * di >= 0 && i + k * di < columns && j + k * dj >= 0 && j + k * dj < rows; k++) {
          if (inside(i + k * di, j + k * dj)) {
            return true;
          }
        }

        return false;
      };
      if ((along(-1, 0) && along(1, 0)) || (along(0, -1) && along(0, 1))) {
        points.push([origin[0] + i * cell, origin[1] + j * cell]);
      }
    }
  }

  return points;
}

/** Share of `cells` that pass `test`. */
const share = <T>(cells: T[], test: (cell: T) => boolean) => cells.filter(test).length / Math.max(1, cells.length);

describe('shapeFromStroke', () => {
  it('grows the same cloud from the same stroke and seed', () => {
    const points = arc(20, () => 1500);
    const a = shapeFromStroke(points, 'ground', [1, 0, 0], 200, 7);
    const b = shapeFromStroke(points, 'ground', [1, 0, 0], 200, 7);
    expect(b).toEqual(a);
  });

  it('centers the volume on the support, with room for the bake to push the surface out', () => {
    const shape = grow(oval, 'ground', 3);
    expect(shape.tightMin).toEqual(shape.tightMax.map((value) => -value));
    for (let axis = 0; axis < 3; axis++) {
      expect(shape.halfExtent[axis]).toBeGreaterThanOrEqual(shape.tightMax[axis] + SURFACE_REACH);
    }
  });

  it('sizes the volume in whole majorant cells of fixed meters', () => {
    const { shape } = shapeFromStroke(arc(20, () => 1500), 'ground', [1, 0, 0], 200, 3);
    for (const half of shape.halfExtent) {
      const cells = (half * 2) / (VOXEL_METERS * CELL_VOXELS);
      expect(cells).toBeCloseTo(Math.round(cells), 6);
    }
  });

  it('turns the local frame so local x follows the given right vector', () => {
    const points: Vec3[] = [
      [0, 1500, 0],
      [0, 1500, 2000]
    ];
    const { shape } = shapeFromStroke(points, 'ground', [0, 0, 1], 200, 1);
    expect(shape.tightMax[0]).toBeGreaterThan(shape.tightMax[2] * 2);
  });

  it("stands a cloud drawn from the side on the stroke's lowest point, reaching up to the stroke", () => {
    const { shape, origin } = shapeFromStroke(mLine, 'wall', [1, 0, 0], 60, 5, 400);
    expect(origin[1] + shape.baseY).toBeCloseTo(1500);
    // The stroke is the top edge: heads touch it from inside, a little over at most.
    const strokeTop = Math.max(...mLine.map((point) => point[1]));
    const top = origin[1] + shape.tightMax[1];
    expect(top).toBeGreaterThan(strokeTop - 60);
    expect(top).toBeLessThan(strokeTop + 40);
    // About as deep as its towers are wide: neither a slab in the stroke's plane nor a long ridge.
    const [width, height, depth] = shape.tightMax.map((half) => half * 2);
    expect(depth).toBeGreaterThan(height * 0.6);
    expect(depth).toBeLessThan(width);
  });

  it('heaps a cloud drawn from above around a dominant tower instead of a plateau', () => {
    for (const seed of [1, 4]) {
      const shape = grow(oval, 'ground', seed);
      const tops: number[] = [];
      for (let i = 0; i < shape.heads.length; i++) {
        if (shape.heads[i]) {
          tops.push(shape.spheres[i * 4 + 1] + shape.spheres[i * 4 + 3] - shape.baseY);
        }
      }

      tops.sort((a, b) => a - b);
      expect(shape.tightMax[1] * 2).toBeGreaterThan(tops[tops.length >> 1] * 2);
    }
  });
});

describe('the support follows the outline', () => {
  it('covers the area drawn from the side and stays inside its stroke', () => {
    for (const [points, seed] of [
      [mLine, 5],
      [wideTop, 2]
    ] as const) {
      const shape = grow(points, 'wall', seed);
      const cells = silhouette(shape, 2);
      // Everything well inside the outline is cloud, and nothing beyond it: outside the outline the
      // support lies at least as far out as the outline, which the bake's lift cannot cross.
      expect(share(cells.filter((cell) => cell.inside > 60), (cell) => cell.covered)).toBeGreaterThan(0.95);
      expect(cells.filter((cell) => cell.covered && cell.signed < -VOXEL_METERS)).toEqual([]);
      const union = cells.filter((cell) => cell.covered || cell.inside > 0);
      expect(share(union, (cell) => cell.covered && cell.inside > 0)).toBeGreaterThan(0.75);
    }
  });

  it('keeps a notch and the hollow of a crescent drawn from above empty', () => {
    for (const points of [notch, crescent]) {
      const shape = grow(points, 'ground', 3);
      const cells = silhouette(shape, 3, 30);
      expect(share(cells.filter((cell) => cell.inside > 60), (cell) => cell.covered)).toBeGreaterThan(0.9);
      expect(cells.filter((cell) => cell.covered && cell.signed < -VOXEL_METERS)).toEqual([]);
    }

    // The crescent's hollow: cells outside the outline with the crescent on both sides of them. There
    // the support lies at least as far away as the outline does, so a hollow wider than twice the
    // billows' lift stays sky after the bake.
    const shape = grow(crescent, 'ground', 3);
    const hollow = hollowOf(shape).filter(([a, b]) => -signedFieldDistance(shape.field, a, b) > HEIGHT_LIMIT);
    expect(hollow.length).toBeGreaterThan(10);
    for (const [a, b] of hollow) {
      for (const y of [shape.baseY + 50, shape.baseY + 200]) {
        expect(supportDistance(shape, [a, y, b])).toBeGreaterThanOrEqual(-signedFieldDistance(shape.field, a, b) - 1e-3);
      }
    }
  });

  it('leaves a narrow neck empty, so it splits the cloud', () => {
    // Two 400 m discs joined by a 40 m wide strip.
    const neck = Math.asin(20 / 400);
    const outline: [number, number][] = [];
    for (let i = 0; i <= 60; i++) {
      const a = neck + (i / 60) * (Math.PI * 2 - neck * 2);
      outline.push([400 + Math.cos(a) * 400, Math.sin(a) * 400]);
    }
    for (let i = 0; i <= 60; i++) {
      const a = Math.PI + neck + (i / 60) * (Math.PI * 2 - neck * 2);
      outline.push([1600 + Math.cos(a) * 400, Math.sin(a) * 400]);
    }
    const { shape } = shapeFromStroke(
      outline.map(([a, b]): Vec3 => [a, 1500, b]),
      'ground',
      [1, 0, 0],
      60,
      2
    );
    // Local x runs from the outline's middle at 1000 m.
    const inNeck = (i: number) => Math.abs(shape.spheres[i]) < 150 && Math.abs(shape.spheres[i + 2]) < 100;
    const spheres = Array.from({ length: shape.spheres.length / 4 }, (_, i) => i * 4);
    expect(spheres.filter(inNeck)).toEqual([]);
    expect(cloudDepth(shape, [0, shape.baseY + 10, 0])).toBeLessThan(0);
    expect(cloudDepth(shape, [-600, shape.baseY + 100, 0])).toBeGreaterThan(0);
  });
});

describe('the base', () => {
  it('is flat and closed across a cloud drawn from the side', () => {
    for (const [points, seed] of [
      [mLine, 5],
      [wideTop, 2]
    ] as const) {
      const shape = grow(points, 'wall', seed);
      const { field } = shape;
      // Along the base, wherever the outline reaches it, the support is there just above it.
      const row = Math.round((shape.baseY + 15 - field.origin[1]) / field.cell);
      const along = Array.from({ length: field.columns }, (_, i) => field.origin[0] + i * field.cell).filter(
        (a) => fieldDistance(field, a, shape.baseY + 15) > 40
      );
      expect(row).toBeGreaterThan(0);
      const solid = along.filter((a) =>
        [-200, -100, 0, 100, 200].some((z) => cloudDepth(shape, [a, shape.baseY + 15, z]) > 0)
      );
      expect(solid.length / along.length).toBeGreaterThan(0.9);
      expect(cloudDepth(shape, [0, shape.baseY - 1, 0])).toBeLessThan(0);
    }
  });

  it('is flat and closed across a footprint drawn from above', () => {
    const shape = grow(oval, 'ground', 11);
    const cells = [];
    for (let a = -900; a <= 900; a += 60) {
      for (let b = -600; b <= 600; b += 60) {
        if (fieldDistance(shape.field, a, b) > 60) {
          cells.push(cloudDepth(shape, [a, shape.baseY + 15, b]) > 0);
        }
      }
    }

    expect(share(cells, (solid) => solid)).toBeGreaterThan(0.9);
    expect(cloudDepth(shape, [0, shape.baseY - 1, 0])).toBeLessThan(0);
  });
});

describe('no primitive dominates', () => {
  it('lets no sphere make most of the silhouette or the surface, and crowns the cloud with heads', () => {
    for (const [points, plane, seed] of [
      [mLine, 'wall', 5],
      [wideTop, 'wall', 2],
      [oval, 'ground', 1]
    ] as const) {
      const shape = grow(points, plane, seed);
      const cells = silhouette(shape, 3, 25).filter((cell) => cell.covered);
      // The largest sphere's disc on the stroke's plane covers well under half of the silhouette.
      const { field, spheres } = shape;
      const [x, y, z, r] = spheres.slice(0, 4);
      const [ca, cb] = plane === 'wall' ? [x, y] : [x, z];
      const inLargest = share(cells, ({ i, j }) =>
        Math.hypot(field.origin[0] + i * field.cell - ca, field.origin[1] + j * field.cell - cb) < r
      );
      expect(inLargest).toBeLessThan(0.45);
      // Seen from the front, no sphere makes more than a third of the surface.
      const counts = new Map<number, number>();
      for (const { nearest } of cells) {
        counts.set(nearest, (counts.get(nearest) ?? 0) + 1);
      }

      expect(Math.max(...counts.values()) / cells.length).toBeLessThan(0.34);
      expect(shape.heads.reduce((sum, head) => sum + head, 0)).toBeGreaterThanOrEqual(3);
    }
  });

  it('fills an outline taller than the tallest thermal with many spheres, not one fallback ball', () => {
    // 1.6 km tall: a tower as slender as a thermal gets would be wider than the 400 m cap, which
    // once left no tower standing and the whole outline to a single sphere.
    const tall = wall([
      [-260, 0],
      [-300, 400],
      [-420, 900],
      [-480, 1300],
      [-300, 1560],
      [0, 1620],
      [300, 1540],
      [460, 1280],
      [420, 880],
      [300, 400],
      [260, 0],
      [-260, 0]
    ]);
    const shape = grow(tall, 'wall', 4);
    const radii = Array.from({ length: shape.spheres.length / 4 }, (_, i) => shape.spheres[i * 4 + 3]);
    expect(radii.length).toBeGreaterThan(5);
    expect(Math.max(...radii)).toBeLessThanOrEqual(400);
    const cells = silhouette(shape, 3);
    expect(share(cells.filter((cell) => cell.inside > 60), (cell) => cell.covered)).toBeGreaterThan(0.9);
    const covered = cells.filter((cell) => cell.covered);
    const counts = new Map<number, number>();
    for (const { nearest } of covered) {
      counts.set(nearest, (counts.get(nearest) ?? 0) + 1);
    }

    expect(Math.max(...counts.values()) / covered.length).toBeLessThan(0.34);
  });
});

describe('outlineField', () => {
  it('measures the distance to the outline, deepest in the middle, and signed outside', () => {
    const field = outlineField(square, 50);
    expect(field.deepest).toBeCloseTo(500, -1);
    expect(fieldDistance(field, 500, 500)).toBeCloseTo(500, -1);
    expect(fieldDistance(field, 100, 500)).toBeCloseTo(100, -1);
    expect(fieldDistance(field, -50, 500)).toBe(0);
    expect(signedFieldDistance(field, 100, 500)).toBeCloseTo(100, -1);
    expect(signedFieldDistance(field, -50, 500)).toBeCloseTo(-50, -1);
  });

  it('widens an open line into a band of the given thickness', () => {
    const line: [number, number][] = Array.from({ length: 40 }, (_, i) => [i * 25, 0]);
    const field = outlineField(line, 40);
    expect(field.deepest).toBeCloseTo(40, -1);
    expect(fieldDistance(field, 500, 0)).toBeGreaterThan(30);
    expect(fieldDistance(field, 500, 45)).toBe(0);
  });
});

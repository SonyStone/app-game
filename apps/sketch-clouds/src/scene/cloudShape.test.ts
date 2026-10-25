import { describe, expect, it } from 'vitest';
import {
  CELL_VOXELS,
  cloudDepth,
  ellipsoidDepth,
  fieldDistance,
  MIN_SPHERE,
  outlineField,
  shapeFromStroke,
  VOXEL_METERS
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

describe('shapeFromStroke', () => {
  it('grows the same cloud from the same stroke and seed', () => {
    const points = arc(20, () => 1500);
    const a = shapeFromStroke(points, 'ground', [1, 0, 0], 200, 7);
    const b = shapeFromStroke(points, 'ground', [1, 0, 0], 200, 7);
    expect(b).toEqual(a);
  });

  it('centers the volume on the body and keeps it inside', () => {
    const { shape } = shapeFromStroke(
      arc(20, () => 1500),
      'ground',
      [1, 0, 0],
      200,
      3
    );
    expect(shape.tightMin).toEqual(shape.tightMax.map((value) => -value));
    for (let axis = 0; axis < 3; axis++) {
      expect(shape.halfExtent[axis]).toBeGreaterThan(shape.tightMax[axis]);
    }
  });

  it('puts the flat base of a cloud drawn from above on the cloud layer, its body closed along it', () => {
    const { shape, origin } = shapeFromStroke(
      arc(20, () => 1500),
      'ground',
      [1, 0, 0],
      200,
      11
    );
    const local = (x: number, y: number): Vec3 => [x - origin[0], y - origin[1], -origin[2]];
    expect(origin[1] + shape.baseY).toBeCloseTo(1500);
    expect(cloudDepth(shape, local(0, 1499))).toBeLessThan(0);
    // The towers' domes close up into one body: no gap to the sky along the band near the base.
    const along = Array.from({ length: 25 }, (_, i) => -600 + i * 50);
    const solid = along.filter((x) => cloudDepth(shape, local(x, 1515)) > 0);
    expect(solid.length).toBeGreaterThanOrEqual(along.length - 2);
  });

  it("stands a cloud drawn from the side on the stroke's lowest point, flat across its width", () => {
    // An open stroke whose right end stays 150 m above its left one, as the f_01 M line does.
    const points = [
      [0, 0],
      [150, 250],
      [300, 350],
      [450, 300],
      [600, 280],
      [800, 380],
      [1000, 520],
      [1150, 500],
      [1250, 380],
      [1300, 150]
    ].map(([x, y]): Vec3 => [x - 650, 1500 + y, 0]);
    const { shape, origin } = shapeFromStroke(points, 'wall', [1, 0, 0], 60, 5, 400);
    const local = (x: number, y: number): Vec3 => [x - origin[0], y - origin[1], -origin[2]];
    expect(origin[1] + shape.baseY).toBeCloseTo(1500);
    for (const x of [-450, 0, 450]) {
      expect(cloudDepth(shape, local(x, 1520))).toBeGreaterThan(0);
    }

    // The stroke is the top edge: the cloud reaches up close to it and no higher.
    const top = origin[1] + shape.tightMax[1];
    expect(top).toBeGreaterThan(1900);
    expect(top).toBeLessThan(2040);
    // About as deep as its towers are wide: neither a slab in the stroke's plane nor a long ridge.
    const [width, height, depth] = shape.tightMax.map((half) => half * 2);
    expect(depth).toBeGreaterThan(height);
    expect(depth).toBeLessThan(width);
  });

  it('grows puffs on puffs, each level finer and patchier, none on the underside', () => {
    const outline = Array.from({ length: 60 }, (_, i): Vec3 => {
      const a = (i / 60) * Math.PI * 2;
      return [Math.cos(a) * 1000, 1500, Math.sin(a) * 700];
    });
    const { shape } = shapeFromStroke(outline, 'ground', [1, 0, 0], 50, 9, 400);
    const { spheres, levels } = shape;
    const largest = [0, 0, 0, 0];
    const area = [0, 0, 0, 0];
    for (let i = 0; i < levels.length; i++) {
      largest[levels[i]] = Math.max(largest[levels[i]], spheres[i * 4 + 3]);
      area[levels[i]] += spheres[i * 4 + 3] ** 2;
      if (levels[i] > 0) {
        // Puffs grow inside the footprint and above the bare band along the base.
        expect(fieldDistance(shape.field, spheres[i * 4], spheres[i * 4 + 2])).toBeGreaterThan(0);
        expect(spheres[i * 4 + 1]).toBeGreaterThan(shape.baseY);
      }
    }

    expect(Math.max(...levels)).toBe(3);
    expect(largest[0] / MIN_SPHERE).toBeGreaterThan(10);
    for (const level of [2, 3]) {
      expect(largest[level]).toBeLessThanOrEqual(largest[level - 1] * 0.6 + 1e-3);
      expect(area[level]).toBeLessThan(area[level - 1] * 0.5);
    }
  });

  it('heaps a cloud drawn from above around a dominant tower instead of a plateau', () => {
    const outline = Array.from({ length: 60 }, (_, i): Vec3 => {
      const a = (i / 60) * Math.PI * 2;
      return [Math.cos(a) * 1000, 1500, Math.sin(a) * 700];
    });
    for (const seed of [1, 4]) {
      const { shape } = shapeFromStroke(outline, 'ground', [1, 0, 0], 50, seed, 400);
      const tops: number[] = [];
      for (let i = 0; i < shape.levels.length; i++) {
        if (shape.levels[i] === 1) {
          tops.push(shape.spheres[i * 4 + 1] + shape.spheres[i * 4 + 3] - shape.baseY);
        }
      }

      tops.sort((a, b) => a - b);
      expect(shape.tightMax[1] * 2).toBeGreaterThan(tops[tops.length >> 1] * 2.5);
    }
  });

  it('sizes the volume in whole majorant cells of fixed meters', () => {
    const { shape } = shapeFromStroke(
      arc(20, () => 1500),
      'ground',
      [1, 0, 0],
      200,
      3
    );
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
});

describe('outlineField', () => {
  it('measures the distance to the outline, deepest in the middle', () => {
    const field = outlineField(square, 50);
    expect(field.deepest).toBeCloseTo(500, -1);
    expect(fieldDistance(field, 500, 500)).toBeCloseTo(500, -1);
    expect(fieldDistance(field, 100, 500)).toBeCloseTo(100, -1);
    expect(fieldDistance(field, -50, 500)).toBe(0);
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

  it('widens an open line into a band of the given thickness', () => {
    const line: [number, number][] = Array.from({ length: 40 }, (_, i) => [i * 25, 0]);
    const field = outlineField(line, 40);
    expect(field.deepest).toBeCloseTo(40, -1);
    expect(fieldDistance(field, 500, 0)).toBeGreaterThan(30);
    expect(fieldDistance(field, 500, 45)).toBe(0);
  });
});

describe('ellipsoidDepth', () => {
  it("measures depth exactly along a flattened sphere's axes", () => {
    // A 100 m sphere flattened to half its thickness along y.
    const spheres = [0, 0, 0, 100];
    const axes = [0, 1, 0, 0.5];
    expect(ellipsoidDepth(spheres, axes, 0, 0, 40, 0)).toBeCloseTo(10);
    expect(ellipsoidDepth(spheres, axes, 0, 80, 0, 0)).toBeCloseTo(20);
    expect(ellipsoidDepth(spheres, axes, 0, 0, 60, 0)).toBeLessThan(0);
  });
});

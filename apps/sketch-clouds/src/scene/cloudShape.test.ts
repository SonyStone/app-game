import { describe, expect, it } from 'vitest';
import { CELL_VOXELS, cloudDepth, fieldDistance, outlineField, shapeFromStroke, VOXEL_METERS } from './cloudShape';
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

  it('puts the flat base of a cloud drawn from above on the cloud layer', () => {
    const { shape, origin } = shapeFromStroke(
      arc(20, () => 1500),
      'ground',
      [1, 0, 0],
      200,
      11
    );
    expect(origin[1] + shape.baseY).toBeCloseTo(1500);
    // Nothing exists below the base, and the middle of the stroke is inside the cloud.
    expect(cloudDepth(shape, [0, shape.baseY - 1, 0])).toBeLessThan(0);
    expect(cloudDepth(shape, [0, shape.baseY + 60, 0])).toBeGreaterThan(0);
  });

  it('fills an upright stroke closed by a chord, full thickness down to its lowest point', () => {
    const points = arc(30, (t) => 1500 + Math.sin(Math.PI * t) * 600);
    const { shape, origin } = shapeFromStroke(points, 'wall', [1, 0, 0], 60, 5);
    const local = (x: number, y: number): Vec3 => [x - origin[0], y - origin[1], -origin[2]];
    expect(origin[1] + shape.baseY).toBeCloseTo(1500);
    // The arc's top reaches ~2100 m; the cloud fills the area under it down to the chord, its frayed
    // edge settling a little inside the line.
    expect(origin[1] + shape.tightMax[1]).toBeGreaterThan(1950);
    expect(cloudDepth(shape, local(0, 1560))).toBeGreaterThan(0);
    expect(cloudDepth(shape, local(0, 1800))).toBeGreaterThan(0);
    expect(cloudDepth(shape, local(-700, 1560))).toBeGreaterThan(0);
    // The chord does not thin the cloud: just above the base it is as deep as halfway up.
    const nearBase = fieldDistance(shape.field, local(0, 1520)[0], local(0, 1520)[1]);
    const halfway = fieldDistance(shape.field, local(0, 1800)[0], local(0, 1800)[1]);
    expect(nearBase).toBeGreaterThan(halfway * 0.9);
  });

  it('builds the body from spheres of very different sizes, all inside the outline', () => {
    const outline = Array.from({ length: 60 }, (_, i): Vec3 => {
      const a = (i / 60) * Math.PI * 2;
      return [Math.cos(a) * 1000, 1500, Math.sin(a) * 700];
    });
    const { shape } = shapeFromStroke(outline, 'ground', [1, 0, 0], 50, 9, 400);
    const radii = Array.from({ length: shape.spheres.length / 4 }, (_, i) => shape.spheres[i * 4 + 3]);
    expect(Math.max(...radii) / Math.min(...radii)).toBeGreaterThan(10);
    for (let i = 0; i < shape.spheres.length; i += 4) {
      expect(fieldDistance(shape.field, shape.spheres[i], shape.spheres[i + 2])).toBeGreaterThan(0);
      expect(shape.spheres[i + 1]).toBeGreaterThanOrEqual(shape.baseY);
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

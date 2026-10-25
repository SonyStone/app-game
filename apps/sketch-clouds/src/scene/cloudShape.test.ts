import { describe, expect, it } from 'vitest';
import { packOutline, puffDistance, shapeFromStroke } from './cloudShape';
import type { Vec3 } from './vec3';

const arc = (count: number, lift: (t: number) => number): Vec3[] =>
  Array.from({ length: count }, (_, i) => {
    const t = i / (count - 1);
    return [t * 2000 - 1000, lift(t), 0];
  });

describe('shapeFromStroke', () => {
  it('grows the same cloud from the same stroke and seed', () => {
    const points = arc(20, () => 1500);
    const a = shapeFromStroke(points, 'ground', [1, 0, 0], 200, 7);
    const b = shapeFromStroke(points, 'ground', [1, 0, 0], 200, 7);
    expect(b).toEqual(a);
  });

  it('centers the volume on the puffs and keeps them inside it', () => {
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
    expect(puffDistance(shape, [0, shape.baseY - 1, 0])).toBeGreaterThan(0);
    expect(puffDistance(shape, [0, shape.baseY + 60, 0])).toBeLessThan(0);
  });

  it('fills an upright stroke closed by a chord, flat at its lowest point', () => {
    const points = arc(30, (t) => 1500 + Math.sin(Math.PI * t) * 600);
    const { shape, origin } = shapeFromStroke(points, 'wall', [1, 0, 0], 60, 5);
    const local = (x: number, y: number): Vec3 => [x - origin[0], y - origin[1], -origin[2]];
    expect(origin[1] + shape.baseY).toBeCloseTo(1500);
    // The arc's top reaches ~2100 m; the cloud fills the area under it down to the chord.
    expect(origin[1] + shape.tightMax[1]).toBeGreaterThan(2050);
    expect(puffDistance(shape, local(0, 1560))).toBeLessThan(0);
    expect(puffDistance(shape, local(0, 1800))).toBeLessThan(0);
    expect(puffDistance(shape, local(-700, 1560))).toBeLessThan(0);
  });

  it('packs the largest discs where the outline is farthest away', () => {
    const square: [number, number][] = [];
    for (let i = 0; i < 40; i++) {
      square.push([i * 25, 0]);
    }
    for (let i = 0; i < 40; i++) {
      square.push([1000, i * 25]);
    }
    for (let i = 0; i < 40; i++) {
      square.push([1000 - i * 25, 1000]);
    }
    for (let i = 0; i < 40; i++) {
      square.push([0, 1000 - i * 25]);
    }
    const discs = packOutline(square, 50, Infinity, () => 1);
    expect(discs[0].radius).toBeCloseTo(500, -1);
    expect(Math.hypot(discs[0].u - 500, discs[0].v - 500)).toBeLessThan(30);
    expect(discs.every((disc) => disc.radius >= 25)).toBe(true);
  });

  it('leaves a narrow neck between two lobes empty', () => {
    // Two 400 m discs joined by a 40 m wide strip; the closing chord is the strip's top edge.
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
    const discs = packOutline(outline, 60, Infinity, () => 1);
    expect(discs.some((disc) => disc.u < 600)).toBe(true);
    expect(discs.some((disc) => disc.u > 1400)).toBe(true);
    expect(discs.every((disc) => disc.u < 820 || disc.u > 1180)).toBe(true);
  });

  it('caps the disc size and widens an open line by the thickness', () => {
    const line: [number, number][] = Array.from({ length: 40 }, (_, i) => [i * 25, 0]);
    const discs = packOutline(line, 40, 30, () => 1);
    expect(discs.length).toBeGreaterThan(5);
    expect(Math.max(...discs.map((disc) => disc.radius))).toBeLessThanOrEqual(30);
    expect(discs.every((disc) => Math.abs(disc.v) < 40)).toBe(true);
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

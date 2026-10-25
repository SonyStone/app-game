import { describe, expect, it } from 'vitest';
import { puffDistance, shapeFromStroke } from './cloudShape';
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

  it('follows an upright stroke so the line traces the top of the cloud', () => {
    const points = arc(30, (t) => 1500 + Math.sin(Math.PI * t) * 600);
    const { shape, origin } = shapeFromStroke(points, 'wall', [1, 0, 0], 150, 5);
    const top = origin[1] + shape.tightMax[1];
    expect(top).toBeGreaterThan(2100);
    expect(top).toBeLessThan(2100 + 150 * 2.5);
    expect(origin[1] + shape.baseY).toBeLessThan(1500);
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

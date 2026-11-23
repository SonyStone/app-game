import { describe, expect, it } from 'vitest';
import { createLimb } from './limb';
import { bindProfileMover } from './profile-mover';
import { rotateAbout, type Vec3 } from './vec3';

const limb = createLimb({ rows: 40, columns: 32 });
const mover = bindProfileMover(limb);
const restKnots = limb.knotVertices.map((v): Vec3 => [limb.positions[v * 3]!, limb.positions[v * 3 + 1]!, limb.positions[v * 3 + 2]!]);

describe('bindProfileMover', () => {
  it('reproduces the rest mesh when the knots stay in place', () => {
    const { positions } = mover.deform(restKnots);
    expect(maxDistance(positions, limb.positions)).toBeLessThan(1e-9);
  });

  it('moves the mesh rigidly when every knot is rotated and translated together', () => {
    const axis: Vec3 = [0.6, 0.0, 0.8];
    const angle = 1.1;
    const shift: Vec3 = [0.3, -0.2, 0.5];
    const move = (p: Vec3): Vec3 => {
      const r = rotateAbout(p, axis, angle);
      return [r[0] + shift[0], r[1] + shift[1], r[2] + shift[2]];
    };
    const expected = new Float64Array(limb.positions.length);

    for (let i = 0; i < expected.length; i += 3) {
      expected.set(move([limb.positions[i]!, limb.positions[i + 1]!, limb.positions[i + 2]!]), i);
    }

    const { positions } = mover.deform(restKnots.map(move));
    expect(maxDistance(positions, expected)).toBeLessThan(1e-6);
  });

  it('scales the mesh uniformly when every knot is scaled about the origin', () => {
    const { positions } = mover.deform(restKnots.map((p): Vec3 => [p[0] * 1.5, p[1] * 1.5, p[2] * 1.5]));
    expect(maxDistance(positions, limb.positions.map((x) => x * 1.5))).toBeLessThan(1e-6);
  });

  it('keeps the free vertices off the curvenet in the solve', () => {
    expect(mover.freeCount).toBeGreaterThan(0);
    expect(mover.freeCount).toBeLessThan(mover.vertexCount);
  });
});

function maxDistance(a: Float64Array, b: Float64Array) {
  let max = 0;

  for (let i = 0; i < a.length; i += 3) {
    max = Math.max(max, Math.hypot(a[i]! - b[i]!, a[i + 1]! - b[i + 1]!, a[i + 2]! - b[i + 2]!));
  }

  return max;
}

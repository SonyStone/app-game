import { add, length, scale, sub, type Vec3 } from './vec3';

/**
 * Evaluates a centripetal Catmull-Rom spline through `knots` at parameter `t`.
 *
 * Span i runs from knot i to knot i + 1 over t ∈ [i, i + 1]. A closed spline
 * has as many spans as knots; an open one has one fewer and is extended past
 * its ends by mirrored knots. Centripetal parametrization avoids cusps and
 * self-loops when knots bunch up, which happens when an animator drags them.
 */
export function evalCatmullRom(knots: readonly Vec3[], closed: boolean, t: number): Vec3 {
  const n = knots.length;
  const spans = closed ? n : n - 1;
  const clamped = Math.min(Math.max(t, 0), spans);
  const i = Math.min(Math.floor(clamped), spans - 1);
  const u = clamped - i;
  const p1 = knots[i % n]!;
  const p2 = knots[(i + 1) % n]!;
  const p0 = closed ? knots[(i - 1 + n) % n]! : i > 0 ? knots[i - 1]! : sub(scale(p1, 2), p2);
  const p3 = closed ? knots[(i + 2) % n]! : i + 2 < n ? knots[i + 2]! : sub(scale(p2, 2), p1);
  return centripetalSegment(p0, p1, p2, p3, u);
}

/** Number of parameter units (spans) of a spline with `knotCount` knots. */
export const spanCount = (knotCount: number, closed: boolean) => (closed ? knotCount : knotCount - 1);

function centripetalSegment(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, u: number): Vec3 {
  const t0 = 0;
  const t1 = t0 + knotInterval(p0, p1);
  const t2 = t1 + knotInterval(p1, p2);
  const t3 = t2 + knotInterval(p2, p3);
  const t = t1 + (t2 - t1) * u;
  const a1 = lerp2(p0, p1, t0, t1, t);
  const a2 = lerp2(p1, p2, t1, t2, t);
  const a3 = lerp2(p2, p3, t2, t3, t);
  const b1 = lerp2(a1, a2, t0, t2, t);
  const b2 = lerp2(a2, a3, t1, t3, t);
  return lerp2(b1, b2, t1, t2, t);
}

function knotInterval(a: Vec3, b: Vec3) {
  return Math.max(Math.sqrt(length(sub(b, a))), 1e-6);
}

function lerp2(a: Vec3, b: Vec3, ta: number, tb: number, t: number): Vec3 {
  const w = (t - ta) / (tb - ta);
  return add(scale(a, 1 - w), scale(b, w));
}

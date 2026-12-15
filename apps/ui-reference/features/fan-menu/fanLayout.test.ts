import { expect, it } from 'vitest';
import { fanLayout, type FanRing } from './fanLayout';
import { inwardAngle, placementPoint } from './placement';
import { scrubAxis, scrubValue } from './scrub';

const view = { width: 240, height: 240 };
const ring: FanRing = { count: 4, item: 44, spacing: 50, spread: 'full', minRadius: 76, gap: 0 };

it('grows a corner ring and keeps all command targets inside a tile', () => {
  const edge = placementPoint({ x: 0, y: 0.5 }, view);
  const corner = placementPoint({ x: 0, y: 0 }, view);
  const atEdge = fanLayout(edge, inwardAngle(edge, view), view, [ring])[0]!;
  const atCorner = fanLayout(corner, inwardAngle(corner, view), view, [ring])[0]!;
  expect(atCorner.radius).toBeGreaterThan(atEdge.radius);
  for (const point of [...atEdge.points, ...atCorner.points]) {
    expect(point.x).toBeGreaterThanOrEqual(26);
    expect(point.y).toBeGreaterThanOrEqual(26);
    expect(point.x).toBeLessThanOrEqual(214);
    expect(point.y).toBeLessThanOrEqual(214);
  }
});

it('respects ring gaps and compact spacing', () => {
  const result = fanLayout({ x: 200, y: 200 }, -Math.PI / 2, { width: 400, height: 400 }, [
    ring,
    { ...ring, count: 2, gap: 55, spread: 'compact' }
  ]);
  expect(result[1]!.radius - result[0]!.radius).toBeGreaterThanOrEqual(55);
  const [a, b] = result[1]!.points;
  expect(Math.hypot(a!.x - b!.x, a!.y - b!.y)).toBeGreaterThan(48);
});

it('compresses the remaining scrub range against an edge in both directions', () => {
  const options = {
    start: 0.7,
    min: 0,
    max: 1,
    room: { more: 4, less: 10 },
    pixelsPerUnit: 160,
    scale: 'linear' as const
  };
  expect(scrubValue({ ...options, travel: 4 })).toBe(1);
  expect(scrubValue({ ...options, travel: -10 })).toBe(0);
  expect(
    scrubValue({
      ...options,
      start: 16,
      min: 1,
      max: 128,
      travel: 36,
      room: { more: 200, less: 200 },
      pixelsPerUnit: 36,
      scale: 'log'
    })
  ).toBe(32);
  expect(scrubAxis({ x: 2, y: 2 }, 8)).toBeUndefined();
  expect(scrubAxis({ x: 9, y: 2 }, 8)).toBe('opacity');
  expect(scrubAxis({ x: 2, y: -9 }, 8)).toBe('size');
});

import { expect, it } from 'vitest';
import { forecastLine } from './forecastLine';

const origin = { x: 0, y: 0 };
const target = { x: 80, y: 0, radius: 10 };
const cast = (options: Partial<Parameters<typeof forecastLine>[0]> = {}) =>
  forecastLine({ origin, aim: { x: 100, y: 0 }, reach: 100, walls: [], target, ...options });

it('stops on the front of a target, ignores bodies behind the shooter and respects reach', () => {
  expect(cast().verdict).toBe('hit');
  expect(cast().end).toEqual({ x: 70, y: 0 });
  expect(cast({ target: { ...target, x: -80 } }).verdict).toBe('miss');
  expect(cast({ reach: 60 })).toMatchObject({ verdict: 'miss', end: { x: 60, y: 0 }, outOfRange: true });
});

it('stops at the nearest wall independent of order, with a perpendicular tick', () => {
  const walls = [90, 30, 50].map((x) => ({ from: { x, y: -10 }, to: { x, y: 10 } }));
  expect(cast({ walls })).toMatchObject({
    verdict: 'blocked',
    end: { x: 30, y: 0 },
    tick: { from: { x: 30, y: 6 }, to: { x: 30, y: -6 } }
  });
});

it('ignores parallel and off-ray walls and does not see through a wall at the target entry', () => {
  expect(cast({ walls: [{ from: { x: 1, y: 2 }, to: { x: 99, y: 2 } }] }).verdict).toBe('hit');
  expect(cast({ walls: [{ from: { x: 70, y: -10 }, to: { x: 70, y: 10 } }] }).verdict).toBe('blocked');
});

it('distinguishes a shallow glance from a miss', () => {
  expect(cast({ target: { ...target, y: 9.5 } }).verdict).toBe('glance');
  expect(cast({ target: { ...target, y: 11 } }).verdict).toBe('miss');
});

it('handles coincident aim and clamps negative reach', () => {
  expect(cast({ aim: origin })).toMatchObject({ verdict: 'miss', end: origin });
  expect(cast({ reach: -2 })).toMatchObject({ verdict: 'miss', end: origin });
});

it('blocks a collinear wall ahead but ignores one wholly behind', () => {
  expect(cast({ walls: [{ from: { x: 20, y: 0 }, to: { x: 40, y: 0 } }] })).toMatchObject({
    verdict: 'blocked',
    end: { x: 20, y: 0 }
  });
  expect(cast({ walls: [{ from: { x: -40, y: 0 }, to: { x: -20, y: 0 } }] }).verdict).toBe('hit');
});

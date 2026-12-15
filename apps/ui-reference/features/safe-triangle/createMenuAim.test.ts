import { createRoot, flush } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { containsPoint, createMenuAim, inTriangle } from './createMenuAim';

const a = { x: 0, y: 0 };
const b = { x: 100, y: -100 };
const c = { x: 100, y: 100 };

describe('geometry', () => {
  it('includes the interior and edges in either winding', () => {
    for (const point of [a, b, c, { x: 50, y: 0 }, { x: 50, y: 50 }]) {
      expect(inTriangle(point, a, b, c)).toBe(true);
      expect(inTriangle(point, c, b, a)).toBe(true);
    }
    expect(inTriangle({ x: 10, y: 40 }, a, b, c)).toBe(false);
    expect(inTriangle({ x: -1, y: 0 }, a, b, c)).toBe(false);
  });

  it('rejects a zero-area triangle and tests inclusive rectangle bounds', () => {
    expect(inTriangle({ x: 0, y: 50 }, a, a, c)).toBe(false);
    expect(inTriangle({ x: 0, y: 50 }, a, { x: 0, y: 100 }, { x: 0, y: 200 })).toBe(false);
    expect(containsPoint({ left: 0, right: 100, top: 0, bottom: 100 }, { x: 100, y: 100 })).toBe(true);
    expect(containsPoint({ left: 0, right: 100, top: 0, bottom: 100 }, { x: 101, y: 50 })).toBe(false);
  });
});

const disposers: (() => void)[] = [];
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  vi.useRealTimers();
});

function setup(stallMs?: number) {
  vi.useFakeTimers();
  const result = createRoot((dispose) => {
    disposers.push(dispose);
    const aim = createMenuAim({
      itemAt: (point) => (point.x < 100 ? (point.y < 30 ? 'first' : 'second') : undefined),
      submenuRect: () => ({ left: 100, right: 200, top: 0, bottom: 200 }),
      stallMs
    });
    return { aim, dispose };
  });
  result.aim.move({ x: 10, y: 20 });
  result.aim.move({ x: 40, y: 40 });
  flush();
  return result;
}

it('freezes the apex and restarts the 400 ms rest timer on movement', () => {
  const { aim } = setup();
  expect(aim.active()).toBe('first');
  expect(aim.triangle()?.aiming).toBe(true);
  const apex = aim.triangle()?.apex;
  vi.advanceTimersByTime(350);
  aim.move({ x: 60, y: 60 });
  flush();
  expect(aim.triangle()?.apex).toEqual(apex);
  vi.advanceTimersByTime(399);
  flush();
  expect(aim.active()).toBe('first');
  vi.advanceTimersByTime(1);
  flush();
  expect(aim.active()).toBe('second');
  expect(aim.triangle()).toBeUndefined();
});

it('switches immediately on leaving the triangle', () => {
  const { aim } = setup();
  aim.move({ x: 15, y: 90 });
  flush();
  expect(aim.active()).toBe('second');
  expect(aim.triangle()?.aiming).toBe(false);
});

it('arrival in the submenu cancels takeover', () => {
  const { aim } = setup();
  aim.move({ x: 110, y: 90 });
  vi.advanceTimersByTime(500);
  flush();
  expect(aim.active()).toBe('first');
  expect(aim.triangle()).toBeUndefined();
});

it('explicit activation and cancellation clear pending work and pointer history', () => {
  const { aim } = setup();
  aim.activate('second');
  vi.advanceTimersByTime(500);
  flush();
  expect(aim.active()).toBe('second');
  aim.cancel();
  aim.move({ x: 10, y: 20 });
  flush();
  expect(aim.active()).toBe('first');
  aim.activate(undefined);
  flush();
  expect(aim.active()).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

it('supports a custom stall and clears its timer on owner disposal', () => {
  const { aim, dispose } = setup(50);
  vi.advanceTimersByTime(50);
  flush();
  expect(aim.active()).toBe('second');
  aim.move({ x: 10, y: 20 });
  aim.move({ x: 40, y: 40 });
  expect(vi.getTimerCount()).toBe(1);
  expect(() => dispose()).not.toThrow();
  expect(vi.getTimerCount()).toBe(0);
  expect(() => aim.move({ x: 10, y: 0 })).not.toThrow();
});

it('cancel keeps the current submenu and prevents a stalled sibling takeover', () => {
  const { aim } = setup();
  aim.cancel();
  vi.advanceTimersByTime(500);
  flush();
  expect(aim.active()).toBe('first');
  expect(aim.triangle()).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

it('opens a row without mounted submenu geometry, then starts tracking when it appears', () => {
  let mounted = false;
  const aim = createRoot((dispose) => {
    disposers.push(dispose);
    return createMenuAim({
      itemAt: () => 'first',
      submenuRect: () => (mounted ? { left: 100, right: 200, top: 0, bottom: 200 } : undefined)
    });
  });
  aim.move({ x: 10, y: 20 });
  flush();
  expect(aim.active()).toBe('first');
  expect(aim.triangle()).toBeUndefined();
  mounted = true;
  aim.move({ x: 20, y: 20 });
  flush();
  expect(aim.triangle()?.aiming).toBe(false);
});

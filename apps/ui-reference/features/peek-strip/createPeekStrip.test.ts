import { createRoot, flush } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import { createPeekStrip, segmentAt } from './createPeekStrip';

const bounds = { left: 10, top: 20, width: 120, height: 30 };
const first = { x: 11, y: 21 };
const last = { x: 129, y: 49 };

it('uses equal segments and rejects both axes, empty lists and degenerate geometry', () => {
  expect(segmentAt(first, bounds, 12)).toBe(0);
  expect(segmentAt({ x: 20, y: 20 }, bounds, 12)).toBe(1);
  expect(segmentAt(last, bounds, 12)).toBe(11);
  for (const point of [
    { x: 9, y: 21 },
    { x: 130, y: 21 },
    { x: 11, y: 19 },
    { x: 11, y: 50 }
  ]) {
    expect(segmentAt(point, bounds, 12)).toBeUndefined();
  }
  expect(segmentAt(first, bounds, 0)).toBeUndefined();
  expect(segmentAt(first, { ...bounds, width: 0 }, 12)).toBeUndefined();
  expect(segmentAt(first, { ...bounds, height: 0 }, 12)).toBeUndefined();
});

function setup() {
  const onPick = vi.fn();
  let items = ['a', 'b', 'c'];
  return {
    ...createRoot((dispose) => ({ strip: createPeekStrip({ items: () => items, onPick }), dispose })),
    onPick,
    replace: () => {
      items = ['x', 'y', 'z'];
    }
  };
}

describe('peek gesture', () => {
  it('previews without committing, ignores foreign pointers, and picks the release location once', () => {
    const { strip, dispose, onPick } = setup();
    expect(strip.begin(first, bounds, 7)).toBe(true);
    expect(strip.begin(last, bounds, 8)).toBe(false);
    strip.move(last, bounds, 8);
    strip.cancel(8);
    expect(strip.release(last, bounds, 8)).toBe(false);
    flush();
    expect(strip.preview()?.item).toBe('a');
    expect(onPick).not.toHaveBeenCalled();
    expect(strip.release(last, bounds, 7)).toBe(true);
    expect(strip.release(last, bounds, 7)).toBe(false);
    flush();
    expect(strip.preview()).toBeUndefined();
    expect(onPick).toHaveBeenCalledExactlyOnceWith('c');
    dispose();
  });

  it('hides outside, permits re-entry, cancels outside even without a final move', () => {
    const { strip, dispose, onPick } = setup();
    const outside = { x: 50, y: 10 };
    strip.begin(first, bounds, 1);
    strip.move(outside, bounds, 1);
    flush();
    expect(strip.preview()).toBeUndefined();
    strip.move(last, bounds, 1);
    flush();
    expect(strip.preview()?.item).toBe('c');
    expect(strip.release(outside, bounds, 1)).toBe(false);
    expect(onPick).not.toHaveBeenCalled();
    dispose();
  });

  it('snapshots choices and prevents pointer cancellation, keyboard overlap and disposed commits', () => {
    const { strip, dispose, onPick, replace } = setup();
    strip.begin(first, bounds, 1);
    replace();
    expect(strip.pick(1)).toBe(false);
    strip.release(last, bounds, 1);
    expect(onPick).toHaveBeenLastCalledWith('c');
    strip.begin(first, bounds, 2);
    strip.cancel(2);
    expect(strip.release(first, bounds, 2)).toBe(false);
    expect(strip.pick(-1)).toBe(false);
    expect(strip.pick(1)).toBe(true);
    expect(onPick).toHaveBeenLastCalledWith('y');
    strip.begin(first, bounds, 3);
    dispose();
    expect(strip.release(first, bounds, 3)).toBe(false);
    expect(strip.begin(first, bounds, 4)).toBe(false);
    expect(strip.pick(0)).toBe(false);
    expect(onPick).toHaveBeenCalledTimes(2);
  });
});

import { createRoot, flush } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import { createValueLadder } from './createValueLadder';

function setup(initial = 24, min = -1000, max = 1000) {
  let value = initial;
  const onCommit = vi.fn();
  const result = createRoot((dispose) => {
    const ladder = createValueLadder({
      value: () => value,
      onInput: (next) => {
        value = next;
      },
      min,
      max,
      onCommit
    });
    return { ...ladder, value: () => value, dispose, onCommit };
  });
  result.begin({ x: 120, y: 120 }, { width: 240, height: 240 }, 7);
  flush();
  return result;
}

describe('value ladder', () => {
  it('accumulates sub-tick movement symmetrically and reverses', () => {
    const ladder = setup();
    ladder.move({ x: 124, y: 120 }, 7);
    ladder.move({ x: 129, y: 120 }, 7);
    expect(ladder.value()).toBe(24);
    ladder.move({ x: 140, y: 120 }, 7);
    expect(ladder.value()).toBe(26);
    ladder.move({ x: 130, y: 120 }, 7);
    expect(ladder.value()).toBe(25);
    ladder.move({ x: 110, y: 120 }, 7);
    expect(ladder.value()).toBe(23);
    ladder.finish(7);
    expect(ladder.onCommit).toHaveBeenCalledExactlyOnceWith(23);
    ladder.dispose();
  });

  it('keeps earlier coarse ticks when changing to a fine row outside the ladder', () => {
    const ladder = setup();
    const at = ladder.position()!;
    ladder.move({ x: 120, y: at.y + 14 }, 7);
    ladder.move({ x: 140, y: at.y + 14 }, 7);
    expect(ladder.value()).toBe(224);
    ladder.move({ x: 140, y: at.y + 126 }, 7);
    expect(ladder.value()).toBe(224);
    ladder.move({ x: 170, y: at.y + 126 }, 7);
    expect(ladder.value()).toBe(224.03);
    ladder.dispose();
  });

  it('clamps every update and reverses immediately at a bound', () => {
    const ladder = setup(99, 0, 100);
    ladder.move({ x: 180, y: 120 }, 7);
    expect(ladder.value()).toBe(100);
    ladder.move({ x: 170, y: 120 }, 7);
    expect(ladder.value()).toBe(99);
    ladder.move({ x: -1000, y: 120 }, 7);
    expect(ladder.value()).toBe(0);
    ladder.dispose();
  });

  it('ignores foreign pointers and restores the initial value on cancellation', () => {
    const ladder = setup();
    ladder.move({ x: 150, y: 120 }, 9);
    expect(ladder.value()).toBe(24);
    expect(ladder.finish(9, true)).toBe(false);
    ladder.move({ x: 150, y: 120 }, 7);
    expect(ladder.value()).toBe(27);
    ladder.finish(7, true);
    flush();
    expect(ladder.value()).toBe(24);
    expect(ladder.position()).toBeUndefined();
    expect(ladder.onCommit).not.toHaveBeenCalled();
    ladder.dispose();
  });

  it('fits all rows at box edges, clamps keyboard edits, and disposes silently', () => {
    const ladder = setup();
    ladder.finish(7);
    ladder.begin({ x: 239, y: 239 }, { width: 240, height: 160 }, 8);
    flush();
    const at = ladder.position()!;
    expect(at.x + 56).toBeLessThanOrEqual(232);
    expect(at.y + at.rowHeight * 5).toBeLessThanOrEqual(152);
    ladder.finish(8, true);
    ladder.change(2000);
    expect(ladder.value()).toBe(1000);
    ladder.change(NaN);
    expect(ladder.value()).toBe(1000);
    ladder.begin({ x: 120, y: 120 }, { width: 240, height: 240 }, 10);
    ladder.onCommit.mockClear();
    ladder.dispose();
    expect(ladder.finish(10)).toBe(false);
    expect(ladder.onCommit).not.toHaveBeenCalled();
  });
});

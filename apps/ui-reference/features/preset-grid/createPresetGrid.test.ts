import { createRoot, flush } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import { createPresetGrid } from './createPresetGrid';
import { placePresetGrid, valueAt } from './gridGeometry';

const layout = () =>
  placePresetGrid({
    presets: [1, 2, 4, 8, 16, 32, 64, 100],
    min: 1,
    max: 100,
    current: 8,
    right: 400,
    y: 120,
    viewport: { width: 500, height: 400 },
    round: (v) => v
  });
const at = (index: number, offset = 0) => {
  const g = layout();
  return [
    g.left + 4 + ((index % 7) + 0.5 + offset) * g.cellWidth,
    g.top + 26 + (Math.floor(index / 7) + 0.5) * g.cellHeight
  ] as const;
};

it('aligns the current row, clamps edges and filters the range', () => {
  const g = layout();
  expect(g.left + g.width).toBe(400);
  expect(at(3)[1]).toBe(120);
  const edge = placePresetGrid({ ...g, min: 4, max: 32, right: 0, y: 0 });
  expect(edge.presets).toEqual([4, 8, 16, 32]);
  expect([edge.left, edge.top]).toEqual([4, 4]);
});

it('holds the central 40%, meets at geometric means and rejects non-cells', () => {
  const g = layout();
  expect(valueAt(g, ...at(3, 0.19))?.value).toBe(8);
  expect(valueAt(g, ...at(3, 0.5))?.value).toBeCloseTo(Math.sqrt(8 * 16));
  expect(valueAt(g, ...at(4, -0.499999))?.value).toBeCloseTo(Math.sqrt(8 * 16), 4);
  expect(valueAt(g, g.left, g.top)).toBeUndefined();
  expect(valueAt(g, ...at(9))).toBeUndefined();
  expect(valueAt({ ...g, scale: 'linear' }, ...at(3, 0.5))?.value).toBe(12);
});

function setup() {
  const preview = vi.fn();
  const commit = vi.fn();
  return createRoot((dispose) => ({
    picker: createPresetGrid({ value: () => 8, onPreview: preview, onPick: commit }),
    preview,
    commit,
    dispose
  }));
}

describe('choosing sessions', () => {
  it('previews during press, ignores foreign pointers and commits the release point once', () => {
    const { picker, preview, commit, dispose } = setup();
    picker.open(layout());
    picker.press(450, 120, 1);
    picker.move(...at(4), 2);
    expect(preview).not.toHaveBeenCalled();
    picker.move(...at(4), 1);
    expect(preview).toHaveBeenLastCalledWith(16);
    expect(commit).not.toHaveBeenCalled();
    picker.release(...at(5), 2);
    picker.release(...at(5), 1);
    picker.release(...at(5), 1);
    expect(commit).toHaveBeenCalledExactlyOnceWith(32);
    flush();
    expect(picker.grid()).toBeUndefined();
    dispose();
  });

  it('keeps an initial tap open, picks on second tap and restores on empty release', () => {
    const { picker, preview, commit, dispose } = setup();
    picker.open(layout());
    picker.press(450, 120, 1, 'touch');
    picker.release(452, 120, 1);
    flush();
    expect(picker.grid()).toBeDefined();
    picker.press(...at(4), 1);
    picker.release(...at(4), 1);
    expect(commit).toHaveBeenCalledExactlyOnceWith(16);
    picker.open(layout());
    picker.press(450, 120, 1);
    picker.move(...at(5), 1);
    picker.release(450, 120, 1);
    expect(preview).toHaveBeenLastCalledWith(8);
    expect(commit).toHaveBeenCalledTimes(1);
    dispose();
  });

  it('cancels only the owning pointer and supports keyboard preview and commit', () => {
    const { picker, preview, commit, dispose } = setup();
    picker.open(layout());
    picker.press(450, 120, 3);
    picker.move(...at(4), 3);
    picker.cancel(4);
    picker.cancel(3);
    expect(preview).toHaveBeenLastCalledWith(8);
    expect(commit).not.toHaveBeenCalled();
    picker.open(layout(), 'tap');
    picker.step(1);
    expect(preview).toHaveBeenLastCalledWith(16);
    picker.commit();
    expect(commit).toHaveBeenCalledExactlyOnceWith(16);
    picker.open(layout());
    picker.step(1);
    picker.cancel();
    expect(preview).toHaveBeenLastCalledWith(8);
    dispose();
  });
});

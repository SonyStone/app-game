import { createRoot, flush } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import { clampCenter, createMarkingMenu, itemAt, markingLayout, slotAt, type MarkingItem } from './createMarkingMenu';

describe('angular slots', () => {
  it('numbers clockwise from north, wraps revolutions and rounds half-slots clockwise', () => {
    expect([0, Math.PI / 2, Math.PI, -Math.PI / 2].map((angle) => slotAt(angle))).toEqual([0, 2, 4, 6]);
    expect(slotAt(-0.01)).toBe(0);
    expect(slotAt(Math.PI * 4)).toBe(0);
    expect(slotAt(Math.PI / 8 - 0.001)).toBe(0);
    expect(slotAt(Math.PI / 8)).toBe(1);
    expect(slotAt(-Math.PI / 8)).toBe(0);
    expect(slotAt(Math.PI / 2, 12)).toBe(3);
  });

  it('has an inclusive threshold 8 px outside the center and no outer distance limit', () => {
    const items = commands();
    const threshold = markingLayout.centerRadius + 8;
    expect(itemAt({ x: 0, y: -threshold + 0.01 }, origin, items)).toBeUndefined();
    expect(itemAt({ x: 0, y: -threshold }, origin, items)?.id).toBe('brush');
    expect(itemAt({ x: 0, y: -10000 }, origin, items)?.id).toBe('brush');
    expect(itemAt({ x: 100, y: 0 }, origin, items)).toBeUndefined();
    expect(itemAt({ x: 0, y: 100 }, origin, items)).toBeUndefined();
  });
});

it('keeps empty releases open, ignores foreign pointers and closes before running', () => {
  const run = vi.fn(() => {
    flush();
    expect(menu.center()).toBeUndefined();
  });
  const { menu, dispose } = createRoot((dispose) => ({
    menu: createMarkingMenu({ items: () => commands(run) }),
    dispose
  }));
  menu.open({ x: 120, y: 120 }, { width: 240, height: 240 }, 7);
  flush();
  menu.move({ x: 120, y: 0 }, 8);
  expect(menu.release({ x: 120, y: 0 }, 8)).toBe(false);
  menu.cancel(8);
  flush();
  expect(menu.highlighted()).toBeUndefined();
  expect(menu.center()).toBeDefined();
  expect(menu.release({ x: 120, y: 120 }, 7)).toBe(false);
  flush();
  expect(menu.center()).toBeDefined();
  expect(menu.choose('disabled')).toBe(false);
  expect(menu.choose('brush')).toBe(true);
  expect(run).toHaveBeenCalledOnce();
  dispose();
});

it('uses the release point and the original press after clamping; cancellation runs nothing', () => {
  const run = vi.fn();
  const { menu, dispose } = createRoot((dispose) => ({
    menu: createMarkingMenu({ items: () => commands(run) }),
    dispose
  }));
  menu.open({ x: 5, y: 5 }, { width: 240, height: 240 }, 1);
  flush();
  expect(menu.center()).toEqual({ x: 98, y: 98 });
  menu.move({ x: 5, y: -100 }, 1);
  flush();
  expect(menu.highlighted()).toBe('brush');
  expect(menu.release({ x: 5, y: 5 }, 1)).toBe(false);
  menu.open({ x: 120, y: 120 }, { width: 240, height: 240 }, 2);
  expect(menu.release({ x: 120, y: -1000 }, 2)).toBe(true);
  expect(run).toHaveBeenCalledOnce();
  menu.open(origin, { width: 240, height: 240 }, 3);
  menu.cancel(3);
  flush();
  expect(menu.center()).toBeUndefined();
  expect(menu.choose('brush')).toBe(false);
  expect(run).toHaveBeenCalledOnce();
  dispose();
});

it('clamps all edges and centers a box too small for the ring', () => {
  expect(clampCenter({ x: -20, y: 1000 }, { width: 240, height: 300 })).toEqual({ x: 98, y: 202 });
  expect(clampCenter(origin, { width: 100, height: 100 })).toEqual({ x: 50, y: 50 });
});

const origin = { x: 0, y: 0 };
function commands(run = vi.fn()): MarkingItem[] {
  return [
    { id: 'brush', label: 'Brush', slot: 0, run },
    { id: 'disabled', label: 'Disabled', slot: 2, disabled: true, run }
  ];
}

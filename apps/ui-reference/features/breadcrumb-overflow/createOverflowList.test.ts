import { describe, expect, it } from 'vitest';
import { visibleCount } from './createOverflowList';

describe('overflow partition', () => {
  it('fits the complete trail without reserving an unnecessary menu', () => {
    expect(visibleCount([20, 30, 40], 110, 32, 'start', 1, 10)).toBe(3);
    expect(visibleCount([], 0, 32)).toBe(0);
    expect(visibleCount([40], 40, 32)).toBe(1);
  });
  it('preserves the suffix or prefix in original order with menu and gaps included', () => {
    expect(visibleCount([10, 20, 70], 100, 25, 'start', 0, 10)).toBe(0);
    expect(visibleCount([10, 20, 70], 100, 25, 'end', 0, 10)).toBe(2);
    expect(visibleCount([20, 30, 40], 75, 25, 'start', 0, 10)).toBe(1);
    expect(visibleCount([20, 30, 40], 74.9, 25, 'start', 0, 10)).toBe(0);
  });
  it('honours a clamped minimum even when it cannot fit', () => {
    expect(visibleCount([100, 100, 100], 5, 32, 'start', 2)).toBe(2);
    expect(visibleCount([100], 0, 32, 'end', 9)).toBe(1);
    expect(visibleCount([100], 0, 32, 'start', -1)).toBe(0);
  });
  it('makes the same decision after shrinking, growing and repeated boundary measurements', () => {
    const widths = [30, 50, 40, 60];
    expect([220, 150, 90, 150, 220, 150].map((size) => visibleCount(widths, size, 30, 'start', 1, 10))).toEqual([
      4, 2, 1, 2, 4, 2
    ]);
  });
});

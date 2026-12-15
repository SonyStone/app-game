import { describe, expect, it } from 'vitest';
import { decideRowMode, shouldReveal, swipeOffset } from './createSwipeRow';

describe('row axis arbitration', () => {
  it('chooses horizontal swipes independently of scrollability and direction', () => {
    for (const scrolls of [true, false]) {
      expect(decideRowMode(-20, 8, scrolls)).toBe('swipe');
      expect(decideRowMode(20, -8, scrolls)).toBe('swipe');
    }
  });
  it('scrolls vertical drags only when the list can scroll, including diagonal ties', () => {
    expect(decideRowMode(5, -20, true)).toBe('scroll');
    expect(decideRowMode(5, -20, false)).toBe('reorder');
    expect(decideRowMode(-12, 12, true)).toBe('scroll');
    expect(decideRowMode(-12, 12, false)).toBe('reorder');
  });
  it('lets a grip override either axis', () => {
    expect(decideRowMode(-40, 2, true, true)).toBe('reorder');
    expect(decideRowMode(2, 40, true, true)).toBe('reorder');
  });
});

describe('distance-only release', () => {
  it('requires strictly more than half the actions width', () => {
    expect(shouldReveal(-55, 112)).toBe(false);
    expect(shouldReveal(-56, 112)).toBe(false);
    expect(shouldReveal(-57, 112)).toBe(true);
    expect(shouldReveal(-112, 112)).toBe(true);
    expect(shouldReveal(20, 112)).toBe(false);
  });
  it('uses the open offset as the base when swiping right to close', () => {
    expect(shouldReveal(-112 + 55, 112)).toBe(true);
    expect(shouldReveal(-112 + 56, 112)).toBe(false);
  });
  it('resists overshoot and prevents rightward travel beyond closed', () => {
    expect(swipeOffset(10, 112)).toBe(0);
    expect(swipeOffset(-50, 112)).toBe(-50);
    expect(swipeOffset(-132, 112)).toBe(-118);
  });
});

import { describe, expect, it } from 'vitest';
import { placePopover, type PopoverSide } from './placePopover';

const base = {
  anchor: { x: 140, y: 130, width: 20, height: 20 },
  card: { width: 100, height: 80 },
  viewport: { x: 0, y: 0, width: 300, height: 300 },
  gap: 10,
  radius: 12,
  arrow: 16
};

describe('placePopover', () => {
  it('centers below and retains a preferred side that fits', () => {
    expect(placePopover(base)).toEqual({ x: 100, y: 160, side: 'bottom', arrowOffset: 50 });
  });

  it.each([
    ['bottom', 140, 280, 'top'],
    ['top', 140, 0, 'bottom'],
    ['right', 280, 130, 'left'],
    ['left', 0, 130, 'right']
  ] satisfies [PopoverSide, number, number, PopoverSide][])('flips %s at the edge', (side, x, y, expected) => {
    expect(placePopover({ ...base, side, anchor: { x, y, width: 20, height: 20 } }).side).toBe(expected);
  });

  it.each([
    [0, 0, 20],
    [280, 200, 80]
  ])('shifts horizontally and clamps the arrow away from corners', (x, expectedX, arrowOffset) => {
    expect(placePopover({ ...base, anchor: { ...base.anchor, x } })).toMatchObject({ x: expectedX, arrowOffset });
  });

  it('shifts vertically for a beside panel and clamps its arrow', () => {
    expect(placePopover({ ...base, side: 'right', anchor: { ...base.anchor, y: 0 } })).toMatchObject({
      y: 0,
      arrowOffset: 20
    });
    expect(placePopover({ ...base, side: 'left', anchor: { ...base.anchor, y: 280 } })).toMatchObject({
      y: 220,
      arrowOffset: 60
    });
  });

  it('uses the roomier opposite when neither fits, keeping the preferred side on ties', () => {
    const card = { width: 100, height: 200 };
    expect(placePopover({ ...base, card }).side).toBe('bottom');
    expect(placePopover({ ...base, card, anchor: { ...base.anchor, y: 190 } })).toMatchObject({ side: 'top', y: 0 });
    expect(placePopover({ ...base, card, anchor: { ...base.anchor, y: 140 } }).side).toBe('bottom');
  });

  it('supports inset viewports and pins oversized cards deterministically', () => {
    expect(placePopover({ ...base, viewport: { x: 30, y: 40, width: 60, height: 50 } })).toMatchObject({
      x: 30,
      y: 40
    });
  });

  it('centers an arrow when the card is too narrow for corner clearance', () => {
    expect(placePopover({ ...base, card: { width: 30, height: 80 } }).arrowOffset).toBe(15);
  });
});

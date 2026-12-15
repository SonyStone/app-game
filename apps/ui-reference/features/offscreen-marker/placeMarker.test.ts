import { describe, expect, it } from 'vitest';
import { placeMarker } from './placeMarker';

const screen = { width: 300, height: 200 };
const place = (x: number, y: number, now = 0, until = 10, inset = 34) =>
  placeMarker({ worldToScreen: () => ({ x, y }), screen, now, until, inset });

describe('placeMarker', () => {
  it('leaves interior points and inset boundaries alone, with no edge property', () => {
    expect(place(150, 100)).toEqual({ x: 150, y: 100, opacity: 1 });
    expect(place(34, 166)).not.toHaveProperty('edge');
  });

  it.each([
    [500, 100, 266, 100, 0],
    [-50, 100, 34, 100, Math.PI],
    [150, -50, 150, 34, -Math.PI / 2],
    [150, 500, 150, 166, Math.PI / 2]
  ])('clamps (%s, %s) and preserves a cardinal angle including zero', (x, y, heldX, heldY, edge) => {
    expect(place(x, y)).toEqual({ x: heldX, y: heldY, opacity: 1, edge });
  });

  it('aims using the original point, even when only one coordinate clamps', () => {
    expect(place(500, 140).edge).toBeCloseTo(Math.atan2(40, 350));
    expect(place(500, -200)).toMatchObject({ x: 266, y: 34 });
    expect(place(500, -200).edge).toBeCloseTo(Math.atan2(-300, 350));
  });

  it('removes the arrow as a panned target enters the safe area', () => {
    expect(place(280, 100)).toHaveProperty('edge', 0);
    expect(place(260, 100)).not.toHaveProperty('edge');
  });

  it('fades over the final 0.8 seconds and never returns negative opacity', () => {
    expect(place(150, 100, 9.2).opacity).toBeCloseTo(1);
    expect(place(150, 100, 9.6).opacity).toBeCloseTo(0.5);
    expect(place(150, 100, 10).opacity).toBe(0);
    expect(place(150, 100, 11).opacity).toBe(0);
  });

  it('supports a caller inset and collapses oversized insets to the centre', () => {
    expect(place(-100, -100, 0, 10, 10)).toMatchObject({ x: 10, y: 10 });
    expect(
      placeMarker({ worldToScreen: () => ({ x: 500, y: -500 }), screen: { width: 40, height: 20 }, now: 0, until: 10 })
    ).toMatchObject({ x: 20, y: 10 });
  });
});

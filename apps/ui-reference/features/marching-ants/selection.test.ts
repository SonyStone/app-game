import { expect, it } from 'vitest';
import { combineSelection, selectionRings, type SelectionOperation } from './selection';

const empty = new Uint8Array(200 * 200);
const rectangle: SelectionOperation = {
  from: { x: 10, y: 10 },
  to: { x: 60, y: 70 },
  shape: 'rectangle',
  mode: 'replace'
};

it('unions overlapping shapes without keeping their internal seam', () => {
  const base = combineSelection(empty, rectangle);
  const union = combineSelection(base, { from: { x: 45, y: 25 }, to: { x: 85, y: 65 }, shape: 'ellipse', mode: 'add' });
  expect(selectionRings(union)).toHaveLength(1);
  expect(union.reduce((a, b) => a + b, 0)).toBeGreaterThan(base.reduce((a, b) => a + b, 0));
  expect(empty.some(Boolean)).toBe(false);
});

it('traces a hole and a disconnected island as separate closed rings', () => {
  const base = combineSelection(empty, rectangle);
  const hole = combineSelection(base, {
    from: { x: 20, y: 20 },
    to: { x: 40, y: 40 },
    shape: 'ellipse',
    mode: 'subtract'
  });
  expect(selectionRings(hole)).toHaveLength(2);
  const island = combineSelection(hole, {
    from: { x: 75, y: 75 },
    to: { x: 90, y: 90 },
    shape: 'ellipse',
    mode: 'add'
  });
  expect(selectionRings(island)).toHaveLength(3);
  expect(island[60 * 200 + 60]).toBe(0);
});

it('normalizes reverse drags, replaces old selections, and ignores zero-area shapes', () => {
  const base = combineSelection(empty, rectangle);
  expect(combineSelection(empty, { ...rectangle, from: rectangle.to, to: rectangle.from })).toEqual(base);
  expect(selectionRings(combineSelection(base, { ...rectangle, to: rectangle.from }))).toEqual([]);
  expect(selectionRings(empty)).toEqual([]);
});

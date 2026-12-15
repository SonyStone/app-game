import { expect, it } from 'vitest';
import { clampCell, placePart, resizePart, type Part } from './createGridBoard';

const part = (id: string, column: number, row: number, columns = 1, rows = 1): Part => ({
  id,
  cell: { column, row },
  span: { columns, rows }
});
const cells = (parts: readonly Part[] | undefined) =>
  parts && Object.fromEntries(parts.map((p) => [p.id, [p.cell.column, p.cell.row]]));
const board = { columns: 6, rows: 4 };

it('pushes a dropped-on part the shorter way, and the parts it runs into along with it', () => {
  const parts = [part('e', 1, 2, 2, 1), part('g', 3, 2), part('d', 0, 3)];

  expect(cells(placePart(parts, part('d', 1, 2), board))).toEqual({ e: [2, 2], g: [4, 2], d: [1, 2] });
});

it('pushes down instead when a push right would leave the board', () => {
  const parts = [part('a', 5, 0), part('b', 4, 2)];

  expect(cells(placePart(parts, part('b', 5, 0), board))).toEqual({ a: [5, 1], b: [5, 0] });
});

it('refuses a placement whose pushes cannot stay on the board', () => {
  const full = { columns: 2, rows: 1 };

  expect(placePart([part('a', 0, 0), part('b', 1, 0)], part('c', 0, 0), full)).toBeUndefined();
});

it('grows a part by its corner, pushing parts beside it right and parts under it down', () => {
  const parts = [part('d', 1, 2), part('e', 2, 2, 2, 1), part('g', 4, 2), part('under', 1, 3)];

  expect(cells(resizePart(parts, 'd', { columns: 2, rows: 1 }, board))).toEqual({
    d: [1, 2],
    e: [3, 2],
    g: [5, 2],
    under: [1, 3]
  });
  // Down would take `under` off the bottom row, so it goes right instead.
  expect(cells(resizePart(parts, 'd', { columns: 1, rows: 2 }, board))?.under).toEqual([2, 3]);
});

it('keeps a growing part to at least one cell and within the board', () => {
  const grown = resizePart([part('a', 4, 0)], 'a', { columns: 9, rows: 0 }, board);

  expect(grown?.[0]?.span).toEqual({ columns: 2, rows: 1 });
});

it('clamps a dragged part onto the board', () => {
  expect(clampCell({ column: -2, row: 5 }, { columns: 2, rows: 2 }, board)).toEqual({ column: 0, row: 2 });
});

import { expect, it } from 'vitest';
import type { Board, Part } from './board';
import { overlap } from './boardView/boardGeometry';
import { penMenuBoard, penStand, withoutPenMenu } from './penMenu';
import { partDefinition } from './parts';
import { visiblePanels } from './windows';

const pitch = 36;
const view = { width: 1280, height: 720 };
const board: Board = {
  panels: [{ id: 'bar', at: { x: 0, y: 0 }, parts: [part('undo', 0, 0)] }, ...penMenuBoard.panels]
};

it('offers known parts that do not overlap, all but the sliders around the pen', () => {
  const { parts } = penMenuBoard.panels[0]!;
  expect(parts.map(({ kind }) => partDefinition(kind)?.kind)).toEqual(parts.map(({ kind }) => kind));
  const entry = shown({ x: 640, y: 360 }).at(-1);
  const tiles = [...entry!.frame.tiles.values()];
  expect(tiles.flatMap((a, index) => tiles.slice(index + 1).filter((b) => overlap(a, b) > 0))).toEqual([]);
});

it('stands the pen in the gap nearest the middle, and in the middle without one', () => {
  expect(penStand(penMenuBoard.panels[0]!.parts)).toEqual({ x: 3, y: 4 });
  expect(penStand([part('a', 0, 0, 4, 2)])).toEqual({ x: 2, y: 1 });
  // A notch in the edge is a gap too.
  expect(penStand([part('a', 0, 0, 2, 1), part('b', 0, 1, 1, 1)])).toEqual({ x: 1.5, y: 1.5 });
});

it('shows the menu only where it is called, with its gap at the pen and no grip', () => {
  expect(shown(undefined).map(({ panel }) => panel.id)).toEqual(['bar']);

  const { frame } = shown({ x: 640, y: 360 }).at(-1)!;
  expect({ x: frame.origin.x + 3 * pitch, y: frame.origin.y + 4 * pitch }).toEqual({ x: 640, y: 360 });
  expect(frame.grip).toBeUndefined();

  const corner = shown({ x: 1279, y: 719 }).at(-1)!.frame.rect;
  expect(corner.left + corner.width).toBeCloseTo(view.width);
  expect(corner.top + corner.height).toBeCloseTo(view.height);

  // In Edit layout it is a floating plate with a grip, once brought out.
  const edited = (at?: { x: number; y: number }) =>
    visiblePanels(pitch, board, undefined, true, view, undefined, at).find(({ panel }) => panel.pen);
  expect(edited()).toBeUndefined();
  expect(edited({ x: 0, y: 0 })!.frame.grip).toBeDefined();
});

it('puts a folder of the menu in its place, over the pen', () => {
  const entries = visiblePanels(pitch, board, 'pen-color', false, view, undefined, { x: 400, y: 360 });
  expect(entries.map(({ panel, called }) => [panel.id, called])).toEqual([
    ['bar', undefined],
    ['pen-color-panel', true]
  ]);
  const { rect } = entries[1]!.frame;
  // Within the gap that a tile leaves at its cell's end.
  expect(Math.abs(rect.left + rect.width / 2 - 400)).toBeLessThan(4);
  expect(Math.abs(rect.top + rect.height / 2 - 360)).toBeLessThan(4);

  // In Edit layout the plate stays, and the folder lies beside it.
  const edited = visiblePanels(pitch, board, 'pen-color', true, view, undefined, { x: 0, y: 0 });
  const [, menu, color] = edited;
  expect(menu!.panel.pen).toBe(true);
  expect(overlap(menu!.frame.rect, color!.frame.rect)).toBe(0);
});

it('takes the menu off a board with the folders only it opens', () => {
  expect(withoutPenMenu(board).panels.map(({ id }) => id)).toEqual(['bar']);
  const plain = { panels: [board.panels[0]!] };
  expect(withoutPenMenu(plain)).toBe(plain);
});

function shown(at: { x: number; y: number } | undefined) {
  return visiblePanels(pitch, board, undefined, false, view, undefined, at);
}

function part(id: string, column: number, row: number, columns = 1, rows = 1): Part {
  return { id, kind: 'action:undo', cell: { column, row }, span: { columns, rows } };
}

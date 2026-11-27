import { expect, it } from 'vitest';
import {
  canDock,
  dockedFrames,
  dockedLayout,
  dockedRoom,
  dockGap,
  frameAt,
  freeSpot,
  panelFrame,
  panelPadding,
  partsBounds,
  pinPanels,
  placeBlock,
  placePart,
  pruneOwned,
  resizePart,
  safeArea,
  spanAfter,
  type Board,
  type Panel,
  type Part,
  type StretchResolver
} from './board';
import { cellGap, referenceCell } from './grid';

const pitch = referenceCell + cellGap;

const part = (id: string, column: number, row: number, columns = 1, rows = 1): Part => ({
  id,
  kind: 'action:undo',
  cell: { column, row },
  span: { columns, rows }
});
/** The registry's answer for the layers strip, which stretches along rows when docked. */
const stripStretches: StretchResolver = (kind) => (kind === 'layers:strip' ? 'rows' : undefined);
const cells = (parts: Part[]) => Object.fromEntries(parts.map((p) => [p.id, [p.cell.column, p.cell.row]]));

it('pushes a neighbour out of the way of a growing part, and the parts behind it along', () => {
  const parts = [part('a', 0, 0), part('b', 1, 0), part('c', 2, 0)];

  const grown = resizePart(parts, 'a', { columns: 2, rows: 1 });

  expect(cells(grown)).toEqual({ a: [0, 0], b: [2, 0], c: [3, 0] });
});

it('leaves parts that are not in the way where they are', () => {
  const parts = [part('a', 0, 0), part('b', 0, 1), part('far', 5, 5)];

  const grown = resizePart(parts, 'a', { columns: 3, rows: 1 });

  expect(cells(grown)).toEqual({ a: [0, 0], b: [0, 1], far: [5, 5] });
});

it('grows downward over a part below by pushing it down', () => {
  const parts = [part('a', 0, 0), part('b', 0, 1, 3, 1)];

  const grown = resizePart(parts, 'a', { columns: 1, rows: 2 });

  expect(cells(grown)).toEqual({ a: [0, 0], b: [0, 2] });
});

it('pushes a dropped-on part right or down, whichever takes fewer cells', () => {
  // A wide part dropped on: moving a down one row beats moving it right two columns.
  expect(cells(placePart([part('a', 0, 0, 2, 1)], part('new', 0, 0, 2, 1)))).toEqual({ a: [0, 1], new: [0, 0] });
  // A tall part dropped on: right beats down.
  expect(cells(placePart([part('a', 0, 0, 1, 3)], part('new', 0, 0, 1, 3)))).toEqual({ a: [1, 0], new: [0, 0] });
  // Never left or up, even dropped on a part's far half.
  expect(cells(placePart([part('a', 0, 0, 2, 1)], part('new', 1, 0)))).toEqual({ a: [0, 1], new: [1, 0] });
});

it('pushes the parts a pushed part runs into along with it', () => {
  const parts = [part('a', 0, 0), part('b', 1, 0), part('c', 1, 1)];

  expect(cells(placePart(parts, part('new', 0, 0)))).toEqual({ a: [1, 0], b: [2, 0], c: [1, 1], new: [0, 0] });
});

it('sizes a panel to its parts, negative cells included', () => {
  expect(partsBounds([part('a', -1, 0), part('b', 1, 2, 2, 1)])).toEqual({ column: -1, row: 0, columns: 4, rows: 3 });
});

it('shifts a panel that would leave the view back in without changing its cells', () => {
  const frame = panelFrame(
    pitch,
    { id: 'p', at: { x: 1, y: 0.5 }, parts: [part('a', 0, 0, 2, 1)] },
    { width: 800, height: 600 }
  );

  expect(frame.rect.left + frame.rect.width).toBe(800);
  expect(frame.origin.x).toBe(frame.rect.left + 6);
});

it('snaps a corner drag to whole cells', () => {
  expect(spanAfter(pitch, { columns: 1, rows: 1 }, { x: pitch * 1.6, y: pitch * 0.4 })).toEqual({
    columns: 3,
    rows: 1
  });
  expect(spanAfter(pitch, { columns: 2, rows: 2 }, { x: -pitch * 5, y: 0 })).toEqual({ columns: 1, rows: 2 });
});

it('places a block of parts as one, pushing the parts in its way past the whole block', () => {
  const block = [part('x', 0, 0, 2, 1), part('y', 0, 1, 1, 1)];

  const placed = placeBlock([part('a', 1, 1)], block, { column: 0, row: 0 });

  // a overlaps the block's 2×2 bounds; the block keeps its own layout.
  expect(cells(placed)).toEqual({ a: [2, 1], x: [0, 0], y: [0, 1] });
});

it('drops the panels of parts that are gone, and the panels of the parts on those', () => {
  const at = { x: 0, y: 0 };
  const board = {
    panels: [
      { id: 'main', at, parts: [part('kept', 0, 0)] },
      { id: 'kept-panel', at, owner: 'kept', parts: [part('inner', 0, 0)] },
      { id: 'gone-panel', at, owner: 'gone', parts: [part('nested', 0, 0)] },
      { id: 'nested-panel', at, owner: 'nested', parts: [part('deep', 0, 0)] }
    ]
  };

  expect(pruneOwned(board).panels.map((panel) => panel.id)).toEqual(['main', 'kept-panel']);
});

it('keeps a panel at the view edge still while it grows, and shifts it in only once kept', () => {
  const view = { width: 400, height: 400 };
  const panel = { id: 'p', at: { x: 0.9, y: 0 }, parts: [part('a', 0, 0)] };
  const { origin } = panelFrame(pitch, panel, view);
  const grown = { ...panel, parts: [part('b', 0, 0), part('a', 1, 0)] };

  expect(frameAt(pitch, grown, origin).origin).toEqual(origin);
  expect(panelFrame(pitch, grown, view).origin.x).toBeLessThan(origin.x);

  const kept = pinPanels(pitch, { panels: [grown] }, new Map([['p', origin]]), view);
  expect(kept.panels[0]?.at).toEqual({ x: origin.x / view.width, y: origin.y / view.height });
});

it('finds a free spot for a new plate beside the panels, clear of them and of the view edges', () => {
  const view = { width: 800, height: 600 };
  const span = { columns: 4, rows: 1 };
  const part = (id: string): Part => ({ id, kind: 'value:size', cell: { column: 0, row: 0 }, span });
  // One plate at the top left, 4 × 1 cells.
  const board = { panels: [{ id: 'a', at: { x: 22 / 800, y: 22 / 600 }, parts: [part('a1')] }] };
  const taken = panelFrame(pitch, board.panels[0]!, view, false).rect;
  const at = freeSpot(pitch, board, view, span);
  const plate = { left: at.x * view.width - panelPadding, top: at.y * view.height - panelPadding };
  expect(plate.left >= taken.left + taken.width + 16 || plate.top >= taken.top + taken.height + 16).toBe(true);
  expect(plate.left).toBeGreaterThanOrEqual(16);
  expect(plate.top).toBeGreaterThanOrEqual(16);
  // Owned panels do not count; a board with only an owned panel gives the top left.
  expect(
    freeSpot(pitch, { panels: [{ id: 'b', owner: 'missing', at: { x: 0, y: 0 }, parts: [part('b1')] }] }, view, span)
  ).toEqual({ x: (16 + panelPadding) / 800, y: (16 + panelPadding) / 600 });
});

it('adapts docked stretch panels to portrait and landscape without mutating stored span and clamps tall undocked panels', () => {
  const cell28Pitch = 28 + cellGap;
  const portrait = { width: 1028, height: 1646 };
  const landscape = { width: 1646, height: 1028 };
  const dockedStrip: Panel = {
    id: 'strip-panel',
    at: { x: 0.9, y: 0.1 },
    dock: 'right',
    parts: [{ id: 's', kind: 'layers:strip', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 8 } }]
  };

  const inPortrait = dockedLayout(cell28Pitch, dockedStrip, portrait, stripStretches);
  const inLandscape = dockedLayout(cell28Pitch, dockedStrip, landscape, stripStretches);
  expect(inPortrait.parts[0]!.span.rows).toBe(Math.floor((portrait.height - 2 * panelPadding + cellGap) / cell28Pitch));
  expect(inLandscape.parts[0]!.span.rows).toBe(
    Math.floor((landscape.height - 2 * panelPadding + cellGap) / cell28Pitch)
  );
  // Original stored span is never overwritten.
  expect(dockedStrip.parts[0]!.span.rows).toBe(8);

  // Undocked tall stretch panel (e.g. stretched to 36 rows in portrait) clamps cleanly in landscape without clipping.
  const tallUndocked: Panel = {
    id: 'tall',
    at: { x: 0.8, y: 0.2 },
    parts: [{ id: 's', kind: 'layers:strip', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 36 } }]
  };
  const clamped = panelFrame(cell28Pitch, tallUndocked, landscape, true, undefined, stripStretches);
  expect(clamped.rect.top).toBeGreaterThanOrEqual(0);
  expect(clamped.rect.top + clamped.rect.height).toBeLessThanOrEqual(landscape.height);
  expect(tallUndocked.parts[0]!.span.rows).toBe(36);
});

it('computes safeArea around docked sidebars, shifts overlapping panels without changing at, and enforces minimum room', () => {
  const cell28Pitch = 28 + cellGap;
  const view = { width: 1028, height: 1646 };
  const dockedStrip: Panel = {
    id: 'strip-panel',
    at: { x: 0.9, y: 0.1 },
    dock: 'right',
    parts: [{ id: 's', kind: 'layers:strip', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 8 } }]
  };
  const rightFree: Panel = {
    id: 'stroke',
    at: { x: 0.98, y: 0.5 },
    parts: [part('size', 0, 0, 2, 5)]
  };
  const board: Board = { panels: [dockedStrip, rightFree] };

  const frames = dockedFrames(cell28Pitch, board, view);
  const dockedRect = frames.get('strip-panel')!.frame.rect;
  expect(dockedRect.left + dockedRect.width).toBe(view.width);
  expect(dockedRect.top).toBe(0);
  expect(dockedRect.height).toBe(view.height);

  const area = safeArea(cell28Pitch, board, view);
  expect(area.left).toBe(0);
  expect(area.width).toBe(view.width - dockedRect.width - dockGap);

  const shifted = panelFrame(cell28Pitch, rightFree, view, true, area);
  expect(shifted.rect.left + shifted.rect.width).toBeLessThanOrEqual(area.width);
  // Stored `at` is untouched; undocking restores the panel to its original edge position.
  expect(rightFree.at).toEqual({ x: 0.98, y: 0.5 });
  const restored = panelFrame(cell28Pitch, rightFree, view, true);
  expect(restored.rect.left + restored.rect.width).toBe(view.width);

  // Refuses docking when remaining safeArea would be narrower than 6 * pitch.
  const narrowView = { width: 7 * cell28Pitch, height: 800 };
  expect(canDock(cell28Pitch, { panels: [dockedStrip] }, 'strip-panel', 'right', narrowView)).toBe(false);
});

it('shortens a docked stretched part to make room for a part dropped on it', () => {
  const strip = { id: 'strip', kind: 'layers:strip', cell: { column: 0, row: 0 }, span: { columns: 5, rows: 20 } };
  const stretch = (kind: string) => (kind === 'layers:strip' ? ('rows' as const) : undefined);

  // Over its lower half: the strip gives up its last rows and the drop lies under it.
  const low = dockedRoom([strip], { column: 1, row: 17 }, { columns: 2, rows: 2 }, stretch);
  expect(low.parts[0]!.span).toEqual({ columns: 5, rows: 18 });
  expect(low.parts[0]!.cell).toEqual({ column: 0, row: 0 });
  expect(low.cell).toEqual({ column: 1, row: 18 });

  // Over its upper half: the strip starts lower and the drop takes its first rows.
  const high = dockedRoom([strip], { column: 0, row: 3 }, { columns: 1, rows: 1 }, stretch);
  expect(high.parts[0]!.span).toEqual({ columns: 5, rows: 19 });
  expect(high.parts[0]!.cell).toEqual({ column: 0, row: 1 });
  expect(high.cell).toEqual({ column: 0, row: 0 });

  // Beside the strip nothing changes.
  const beside = dockedRoom([strip], { column: 5, row: 3 }, { columns: 1, rows: 1 }, stretch);
  expect(beside.parts).toEqual([strip]);
  expect(beside.cell).toEqual({ column: 5, row: 3 });
});

it('keeps panel positions finite while the view has no size', () => {
  const board: Board = { panels: [{ id: 'p', at: { x: 0.3, y: 0.4 }, parts: [part('a', 0, 0)] }] };
  const pinned = pinPanels(pitch, board, new Map([['p', { x: 10, y: 20 }]]), { width: 0, height: 0 });
  expect(pinned.panels[0]!.at).toEqual({ x: 0.3, y: 0.4 });
  const spot = freeSpot(pitch, board, { width: 0, height: 0 }, { columns: 1, rows: 1 });
  expect(Number.isFinite(spot.x) && Number.isFinite(spot.y)).toBe(true);
});

it('stretches only what the resolver it is given says, keeping no list of its own', () => {
  const docked: Panel = {
    id: 'strip-panel',
    at: { x: 0.9, y: 0.1 },
    dock: 'right',
    parts: [{ id: 's', kind: 'layers:strip', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 8 } }]
  };
  const view = { width: 1028, height: 1646 };
  expect(dockedLayout(pitch, docked, view).parts[0]!.span.rows).toBe(8);
  const future: Panel = { ...docked, parts: [{ ...docked.parts[0]!, kind: 'layers:future' }] };
  expect(dockedLayout(pitch, future, view, () => 'rows').parts[0]!.span.rows).toBeGreaterThan(8);
});

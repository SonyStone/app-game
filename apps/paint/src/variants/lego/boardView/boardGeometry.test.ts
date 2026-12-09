import { describe, expect, it } from 'vitest';
import { cellGap, partsBounds, type Board, type Panel, type Part } from '../board';
import { visiblePanels } from '../windows';
import {
  bandRect,
  besideBlock,
  clampEditBar,
  computeGrabOffset,
  computeInitialEditBarSpot,
  defaultEditBarHeight,
  defaultEditBarWidth,
  dockActionForPanel,
  duplicateSelectedBoard,
  editBarViewRect,
  grow,
  insideRect,
  overlap,
  partHeightPx,
  partRect,
  pointerTarget,
  putAwaySelectedBoard,
  resolveDockPreview,
  selectedWholePanel,
  selectionBlock,
  selectionPadding,
  selectionRect,
  toggleDockPanelBoard
} from './boardGeometry';

const pitch = 32;
const view = { width: 1024, height: 768 };

function makePart(id: string, kind: string, column = 0, row = 0, columns = 1, rows = 1): Part {
  return { id, kind, cell: { column, row }, span: { columns, rows } };
}

function makePanel(id: string, x: number, y: number, parts: Part[], extra?: Partial<Panel>): Panel {
  return { id, at: { x, y }, parts, ...extra };
}

describe('boardGeometry', () => {
  it('clamps edit bar coordinates inside bounds with an 8px margin', () => {
    const bar = { width: 200, height: 50 };
    const bounds = { left: 100, top: 20, width: 800, height: 600 };

    expect(clampEditBar({ x: -50, y: 0 }, bar, bounds)).toEqual({ x: 108, y: 28 });
    expect(clampEditBar({ x: 999, y: 999 }, bar, bounds)).toEqual({ x: 692, y: 562 });
    expect(clampEditBar({ x: 300, y: 200 }, bar, bounds)).toEqual({ x: 300, y: 200 });
  });

  it('computes initial edit bar spot from stored fraction or freeSpot', () => {
    const board: Board = {
      panels: [makePanel('p1', 0, 0, [makePart('a', 'action:undo', 0, 0, 4, 3)])]
    };
    const bar = { width: defaultEditBarWidth, height: defaultEditBarHeight };
    const minimumSpan = (room: { width: number; height: number }) => ({
      columns: Math.max(1, Math.ceil((room.width + cellGap) / pitch)),
      rows: Math.max(1, Math.ceil((room.height + cellGap) / pitch))
    });

    const restored = computeInitialEditBarSpot(pitch, board, view, bar, { x: 0.5, y: 0.5 }, minimumSpan);
    expect(restored).toEqual({ x: 512, y: 384 });

    const auto = computeInitialEditBarSpot(pitch, board, view, bar, undefined, minimumSpan);
    expect(auto.x).toBeGreaterThanOrEqual(8);
    expect(auto.y).toBeGreaterThanOrEqual(8);
  });

  it('converts overlay edit bar position to board view rect', () => {
    const rect = editBarViewRect(
      { x: 100, y: 50 },
      { width: 200, height: 48 },
      { x: 20, y: 30 },
      { left: 10, top: 15 }
    );
    expect(rect).toEqual({ left: 110, top: 65, width: 200, height: 48 });
  });

  it('applies hysteresis to screen-edge dock previews and respects allowed predicate', () => {
    const allowAll = () => true;
    const allowNone = () => false;

    expect(resolveDockPreview(undefined, pitch - 1, 200, view.width, pitch, allowAll)).toBe('left');
    expect(resolveDockPreview(undefined, pitch - 1, 200, view.width, pitch, allowNone)).toBeUndefined();
    expect(resolveDockPreview('left', pitch * 1.5, 250, view.width, pitch, allowAll)).toBe('left');
    expect(resolveDockPreview('left', pitch * 1.5 + 1, 250, view.width, pitch, allowAll)).toBeUndefined();

    expect(resolveDockPreview(undefined, view.width - 100, view.width - pitch + 1, view.width, pitch, allowAll)).toBe(
      'right'
    );
    expect(resolveDockPreview('right', view.width - 200, view.width - pitch * 1.5, view.width, pitch, allowAll)).toBe(
      'right'
    );
    expect(
      resolveDockPreview('right', view.width - 200, view.width - pitch * 1.5 - 1, view.width, pitch, allowAll)
    ).toBeUndefined();
  });

  it('selects the top-most panel containing pointer within its 0.5 * pitch halo', () => {
    const board: Board = {
      panels: [
        makePanel('bottom', 0.1, 0.1, [makePart('a', 'action:undo', 0, 0, 2, 2)]),
        makePanel('top', 0.12, 0.12, [makePart('b', 'action:redo', 0, 0, 2, 2)])
      ]
    };
    const entries = visiblePanels(pitch, board, undefined, true, view);
    const bottomRect = entries[0]!.frame.rect;
    const topRect = entries[1]!.frame.rect;

    // Inside overlap -> topmost panel wins.
    expect(pointerTarget(entries, { x: topRect.left + 4, y: topRect.top + 4 }, pitch)?.panel.id).toBe('top');

    // Inside bottom halo on left edge, outside top halo.
    expect(pointerTarget(entries, { x: bottomRect.left - pitch / 2 + 1, y: bottomRect.top + 2 }, pitch)?.panel.id).toBe(
      'bottom'
    );

    // Far away -> undefined.
    expect(pointerTarget(entries, { x: 900, y: 700 }, pitch)).toBeUndefined();
  });

  it('places duplicated blocks beside the original where there is room', () => {
    // Center -> fits on right.
    const right = besideBlock(pitch, { x: 300, y: 300 }, { columns: 2, rows: 2 }, view);
    expect(right.x * view.width).toBeGreaterThan(300);

    // Near right edge -> falls back to left.
    const left = besideBlock(pitch, { x: 950, y: 300 }, { columns: 2, rows: 2 }, view);
    expect(left.x * view.width).toBeLessThan(950);
  });

  it('computes overlap, grow, partRect, bandRect, and insideRect accurately', () => {
    const a = { left: 10, top: 20, width: 100, height: 50 };
    const b = { left: 60, top: 40, width: 100, height: 50 };
    expect(overlap(a, b)).toBe(50 * 30);
    expect(overlap(a, { left: 200, top: 200, width: 10, height: 10 })).toBe(0);
    expect(grow(a, 5)).toEqual({ left: 5, top: 15, width: 110, height: 60 });
    expect(bandRect({ x: 90, y: 80 }, { x: 20, y: 30 })).toEqual({ left: 20, top: 30, width: 70, height: 50 });
    expect(partRect(pitch, makePart('p', 'action:undo', 2, 1, 3, 2), { x: 10, y: 20 })).toEqual({
      left: 74,
      top: 52,
      width: 3 * pitch - cellGap,
      height: 2 * pitch - cellGap
    });
    expect(insideRect({ x: 10, y: 20 }, a)).toBe(true);
    expect(insideRect({ x: 9, y: 20 }, a)).toBe(false);
    expect(insideRect({ x: 0, y: 0 }, { left: 0, top: 0, width: 0, height: 10 })).toBe(false);
  });

  it('maps grab offsets proportionally for scaled catalog tiles and preserves board press offsets', () => {
    const scaled = computeGrabOffset(
      { x: 125, y: 210 },
      { left: 100, top: 200, width: 50, height: 20 },
      { columns: 4, rows: 1 },
      28,
      pitch,
      true,
      false
    );
    expect(scaled.x).toBeCloseTo((25 / 50) * (4 * pitch - cellGap));
    expect(scaled.y).toBeCloseTo((10 / 20) * (1 * pitch - cellGap));

    const corner = computeGrabOffset(
      { x: 150, y: 250 },
      { left: 100, top: 200, width: 100, height: 100 },
      { columns: 2, rows: 2 },
      28,
      pitch,
      true,
      true
    );
    expect(corner).toEqual({ x: 14, y: 14 });

    const boardPart = computeGrabOffset(
      { x: 130, y: 215 },
      { left: 100, top: 200, width: 60, height: 60 },
      { columns: 2, rows: 2 },
      28,
      pitch,
      false,
      false
    );
    expect(boardPart).toEqual({ x: 30, y: 15 });
  });

  it('computes selection rects, blocks, whole-panel detection, put-away, and duplication', () => {
    const board: Board = {
      panels: [
        makePanel('p1', 0.1, 0.1, [
          makePart('a', 'action:undo', 0, 0, 1, 1),
          makePart('b', 'action:redo', 1, 0, 1, 1)
        ])
      ]
    };
    const entries = visiblePanels(pitch, board, undefined, true, view);
    const all = new Set(['a', 'b']);

    const rect = selectionRect(entries, all, pitch)!;
    const expectedA = partRect(pitch, board.panels[0]!.parts[0]!, entries[0]!.frame.origin);
    expect(rect.left).toBe(expectedA.left - selectionPadding);
    expect(rect.top).toBe(expectedA.top - selectionPadding);

    expect(selectedWholePanel(board, all)?.id).toBe('p1');
    expect(selectedWholePanel(board, new Set(['a']))).toBeUndefined();

    const block = selectionBlock(entries, all, pitch)!;
    expect(block.ids).toEqual(['a', 'b']);
    expect(block.span).toEqual({ columns: 2, rows: 1 });

    const duplicated = duplicateSelectedBoard(board, block, view, pitch, () => 'dup-panel');
    expect(duplicated.board.panels).toHaveLength(2);
    expect(duplicated.selectedIds.size).toBe(2);

    const afterPutAway = putAwaySelectedBoard(board, new Set(['a']));
    expect(afterPutAway.panels[0]!.parts.map((part) => part.id)).toEqual(['b']);
  });

  it('stretches bottommost row-stretchable part height in docked panels and toggles dock side', () => {
    const strip = makePart('strip', 'layers:strip', 0, 0, 3, 5);
    const panel = makePanel('tall', 0.85, 0.1, [strip], { dock: 'right' });
    const bounds = partsBounds(panel.parts);
    const stretch = (kind: string) => (kind === 'layers:strip' ? ('rows' as const) : undefined);

    const stretchedHeight = partHeightPx(strip, panel, 768, bounds, pitch, stretch);
    expect(stretchedHeight).toBeGreaterThan(strip.span.rows * pitch - cellGap);

    const board: Board = { panels: [{ ...panel, dock: undefined }] };
    const entries = visiblePanels(pitch, board, undefined, true, view, undefined, stretch);
    expect(dockActionForPanel(board, board.panels[0], view, pitch, stretch)).toBe('dock');

    const docked = toggleDockPanelBoard(board, board.panels[0]!, entries, view, pitch, stretch)!;
    expect(docked.panels[0]!.dock).toBe('right');
    expect(dockActionForPanel(docked, docked.panels[0], view, pitch, stretch)).toBe('undock');

    const undocked = toggleDockPanelBoard(docked, docked.panels[0]!, entries, view, pitch, stretch)!;
    expect(undocked.panels[0]!.dock).toBeUndefined();
  });
});

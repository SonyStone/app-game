import { describe, expect, it } from 'vitest';
import { findPart, safeArea, type Board, type Panel, type Part, type Rect } from '../board';
import { visiblePanels } from '../windows';
import {
  activeSelection,
  carriedPartIds,
  isPartCarried,
  joinDelay,
  joinHoverTarget,
  reduceBoardInteraction,
  reorderDelay,
  shownBoard,
  type BoardInteractionContext,
  type BoardInteractionEffect,
  type BoardInteractionEvent,
  type BoardInteractionState,
  type PartPolicy
} from './boardInteraction';

const pitch = 32;
const cell = 28;
const view = { left: 0, top: 0, width: 1024, height: 768 };
const discardRect: Rect = { left: 400, top: 14, width: 220, height: 44 };

function makePart(id: string, kind: string, column = 0, row = 0, columns = 1, rows = 1): Part {
  return { id, kind, cell: { column, row }, span: { columns, rows } };
}

function makePanel(id: string, x: number, y: number, parts: Part[], extra?: Partial<Panel>): Panel {
  return { id, at: { x, y }, parts, ...extra };
}

function makeContext(board: Board, overrides: Partial<BoardInteractionContext> = {}): BoardInteractionContext {
  const stretch = overrides.policy?.stretch;
  return {
    board,
    editing: true,
    catalogOpen: false,
    openPanel: undefined,
    view,
    pitch,
    cell,
    discardRect,
    safeArea: safeArea(pitch, board, view, overrides.editing ?? true, stretch),
    editBarSize: { width: 210, height: 56 },
    ...overrides
  };
}

/** An idle state, with `selected` parts and other fields as given. */
function idle(overrides: Partial<BoardInteractionState> = {}): BoardInteractionState {
  return {
    drag: undefined,
    pending: undefined,
    press: undefined,
    selected: new Set<string>(),
    spawn: undefined,
    editBarPos: undefined,
    editBarDrag: undefined,
    ...overrides
  };
}

function step(state: BoardInteractionState, event: BoardInteractionEvent, ctx: BoardInteractionContext) {
  return reduceBoardInteraction(state, event, ctx);
}

function committedBoard(effects: BoardInteractionEffect[]): Board | undefined {
  const effect = effects.find(
    (candidate): candidate is Extract<BoardInteractionEffect, { type: 'commit-board' }> =>
      candidate.type === 'commit-board'
  );
  return effect?.board;
}

describe('boardInteraction state machine', () => {
  it('lifts a board part to a new panel and restores the original board on Escape mid-drag', () => {
    const board: Board = {
      panels: [
        makePanel('p1', 0.1, 0.1, [makePart('a', 'action:undo', 0, 0, 1, 1), makePart('b', 'action:redo', 1, 0, 1, 1)])
      ]
    };
    const ctx = makeContext(board);
    let state = idle();

    // Start dragging part 'a' off multi-part panel p1.
    const start = step(
      state,
      {
        type: 'press-part',
        pointer: 1,
        point: { x: 110, y: 85 },
        panel: board.panels[0]!,
        part: board.panels[0]!.parts[0]!,
        origin: { x: 102, y: 76 },
        elementRect: { left: 102, top: 76, width: 28, height: 28 }
      },
      ctx
    );
    state = start.state;
    expect(start.handled).toBe(true);
    expect(state.drag?.type).toBe('part');
    expect(isPartCarried(state.drag, 'a')).toBe(false);

    // Move away into open board space -> becomes carried and previews a new panel.
    const moved = step(state, { type: 'pointer-move', pointer: 1, point: { x: 520, y: 420 } }, ctx);
    state = moved.state;
    expect(isPartCarried(state.drag, 'a')).toBe(true);
    expect(carriedPartIds(state.drag)).toBe('a');
    const preview = shownBoard(board, state.drag, ctx);
    expect(preview.panels).toHaveLength(2);

    // Escape mid-drag cancels the drag and restores the original board with no commit.
    const escaped = step(state, { type: 'escape' }, ctx);
    expect(escaped.handled).toBe(true);
    expect(escaped.state.drag).toBeUndefined();
    expect(committedBoard(escaped.effects)).toBeUndefined();
    expect(shownBoard(board, escaped.state.drag, ctx)).toBe(board);

    // Escape while idle is not consumed so outer dialogs/edit mode handle it.
    const idleEscape = step(escaped.state, { type: 'escape' }, ctx);
    expect(idleEscape.handled).toBe(false);
  });

  it('removes a dragged board part or panel when dropped over the discard zone', () => {
    const board: Board = {
      panels: [
        makePanel('p1', 0.1, 0.1, [makePart('a', 'action:undo', 0, 0, 1, 1), makePart('b', 'action:redo', 1, 0, 1, 1)]),
        makePanel('p2', 0.5, 0.4, [makePart('c', 'action:fill', 0, 0, 1, 1)])
      ]
    };
    const ctx = makeContext(board);

    // 1) Drop part 'a' on discard capsule -> removes only 'a'.
    let state = step(
      idle(),
      {
        type: 'press-part',
        pointer: 1,
        point: { x: 110, y: 85 },
        panel: board.panels[0]!,
        part: board.panels[0]!.parts[0]!,
        origin: { x: 102, y: 76 },
        elementRect: { left: 102, top: 76, width: 28, height: 28 }
      },
      ctx
    ).state;
    state = step(state, { type: 'pointer-move', pointer: 1, point: { x: 480, y: 30 } }, ctx).state;
    const droppedPart = step(state, { type: 'pointer-up', pointer: 1, point: { x: 480, y: 30 } }, ctx);
    const afterPartDiscard = committedBoard(droppedPart.effects)!;
    expect(findPart(afterPartDiscard, 'a')).toBeUndefined();
    expect(findPart(afterPartDiscard, 'b')).toBeDefined();

    // 2) Drop single-part panel 'p2' on discard capsule -> removes entire panel 'p2'.
    const entries = visiblePanels(pitch, board, undefined, true, view);
    const p2Entry = entries.find((entry) => entry.panel.id === 'p2')!;
    let panelState = step(
      idle(),
      {
        type: 'press-part',
        pointer: 2,
        point: { x: p2Entry.frame.origin.x + 10, y: p2Entry.frame.origin.y + 10 },
        panel: p2Entry.panel,
        part: p2Entry.panel.parts[0]!,
        origin: p2Entry.frame.origin,
        elementRect: { left: p2Entry.frame.origin.x, top: p2Entry.frame.origin.y, width: 28, height: 28 }
      },
      ctx
    ).state;
    panelState = step(panelState, { type: 'pointer-move', pointer: 2, point: { x: 480, y: 30 } }, ctx).state;
    const droppedPanel = step(panelState, { type: 'pointer-up', pointer: 2, point: { x: 480, y: 30 } }, ctx);
    const afterPanelDiscard = committedBoard(droppedPanel.effects)!;
    expect(afterPanelDiscard.panels.find((panel) => panel.id === 'p2')).toBeUndefined();
    expect(droppedPanel.state.selected.size).toBe(0);
  });

  it('clamps resize to 1x1 minimum and undocks a docked row-stretching panel when dragged up', () => {
    const stretchPolicy: PartPolicy = {
      stretch: (kind) => (kind === 'layers:strip' ? 'rows' : undefined)
    };
    const board: Board = {
      panels: [
        makePanel('free', 0.2, 0.2, [makePart('box', 'action:undo', 0, 0, 2, 2)]),
        makePanel('docked', 0, 0, [makePart('strip', 'layers:strip', 0, 0, 3, 20)], { dock: 'left' })
      ]
    };
    const ctx = makeContext(board, { policy: stretchPolicy });

    // 1) Shrinking way past zero clamps to 1x1.
    let state = step(
      idle(),
      {
        type: 'start-resize',
        pointer: 1,
        point: { x: 300, y: 300 },
        panel: 'free',
        id: 'box',
        span: { columns: 2, rows: 2 }
      },
      ctx
    ).state;
    state = step(state, { type: 'pointer-move', pointer: 1, point: { x: 50, y: 50 } }, ctx).state;
    const resized = step(state, { type: 'pointer-up', pointer: 1, point: { x: 50, y: 50 } }, ctx);
    expect(findPart(committedBoard(resized.effects)!, 'box')?.part.span).toEqual({ columns: 1, rows: 1 });

    // 2) Docked row-stretchable part dragged horizontally keeps dock and stored rows.
    let dockState = step(
      idle(),
      {
        type: 'start-resize',
        pointer: 2,
        point: { x: 100, y: 700 },
        panel: 'docked',
        id: 'strip',
        span: { columns: 3, rows: 20 }
      },
      ctx
    ).state;
    dockState = step(dockState, { type: 'pointer-move', pointer: 2, point: { x: 100 + pitch, y: 700 } }, ctx).state;
    const widenPreview = shownBoard(board, dockState.drag, ctx);
    expect(widenPreview.panels.find((panel) => panel.id === 'docked')?.dock).toBe('left');
    expect(findPart(widenPreview, 'strip')?.part.span).toEqual({ columns: 4, rows: 20 });

    // 3) Dragging corner up undocks the panel at the dragged row count.
    dockState = step(dockState, { type: 'pointer-move', pointer: 2, point: { x: 100, y: 700 - pitch * 5 } }, ctx).state;
    const undockPreview = shownBoard(board, dockState.drag, ctx);
    expect(undockPreview.panels.find((panel) => panel.id === 'docked')?.dock).toBeUndefined();
    expect(findPart(undockPreview, 'strip')?.part.span).toEqual({ columns: 3, rows: 15 });
  });

  it('docks a panel dragged to screen edge, undocks via toggle-dock, and merges only after joinDelay dwell', () => {
    const stretchPolicy: PartPolicy = {
      stretch: (kind) => (kind === 'layers:strip' ? 'rows' : undefined)
    };
    const board: Board = {
      panels: [
        makePanel('tall', 0.08, 0.05, [makePart('strip', 'layers:strip', 0, 0, 3, 12)]),
        makePanel('target', 0.45, 0.35, [makePart('undo', 'action:undo', 0, 0, 4, 2)])
      ]
    };
    const ctx = makeContext(board, { policy: stretchPolicy });
    const entries = visiblePanels(pitch, board, undefined, true, view, undefined, stretchPolicy.stretch);
    const tallEntry = entries.find((entry) => entry.panel.id === 'tall')!;
    const targetEntry = entries.find((entry) => entry.panel.id === 'target')!;

    // Start dragging tall panel over target panel.
    let state = step(
      idle(),
      {
        type: 'start-panel-drag',
        pointer: 1,
        point: { x: tallEntry.frame.origin.x + 12, y: tallEntry.frame.origin.y + 12 },
        panel: tallEntry.panel,
        origin: tallEntry.frame.origin,
        tappedPartId: 'strip'
      },
      ctx
    ).state;

    const overTarget = {
      x: targetEntry.frame.rect.left + targetEntry.frame.rect.width / 2,
      y: targetEntry.frame.rect.top + targetEntry.frame.rect.height / 2
    };
    const hovered = step(state, { type: 'pointer-move', pointer: 1, point: overTarget }, ctx);
    state = hovered.state;
    expect(joinHoverTarget(state.drag)).toBe('target');
    expect(state.pending).toMatchObject({ key: 'panel-join:target', delayMs: joinDelay });
    // Target is NOT yet exploded before dwell elapses.
    expect(shownBoard(board, state.drag, ctx).panels).toHaveLength(2);

    // Move onward to right edge without dwelling -> cancels dwell and previews right dock.
    const edgeMove = step(state, { type: 'pointer-move', pointer: 1, point: { x: 1000, y: 290 } }, ctx);
    state = edgeMove.state;
    expect(state.pending).toBeUndefined();
    expect(state.drag?.type === 'panel' && state.drag.dockPreview).toBe('right');

    const docked = step(state, { type: 'pointer-up', pointer: 1, point: { x: 1000, y: 290 } }, ctx);
    const dockedBoard = committedBoard(docked.effects)!;
    expect(dockedBoard.panels.find((panel) => panel.id === 'tall')?.dock).toBe('right');

    // Toggle-dock undocks the docked panel.
    const undocked = step(
      idle(),
      { type: 'toggle-dock', panelId: 'tall' },
      makeContext(dockedBoard, { policy: stretchPolicy })
    );
    const undockedBoard = committedBoard(undocked.effects)!;
    expect(undockedBoard.panels.find((panel) => panel.id === 'tall')?.dock).toBeUndefined();

    // Deliberate dwell over target merges after dwell-timeout fires.
    let mergeState = step(
      idle(),
      {
        type: 'start-panel-drag',
        pointer: 2,
        point: { x: tallEntry.frame.origin.x + 12, y: tallEntry.frame.origin.y + 12 },
        panel: tallEntry.panel,
        origin: tallEntry.frame.origin
      },
      ctx
    ).state;
    mergeState = step(mergeState, { type: 'pointer-move', pointer: 2, point: overTarget }, ctx).state;
    mergeState = step(mergeState, { type: 'dwell-timeout', key: 'panel-join:target' }, ctx).state;
    expect(shownBoard(board, mergeState.drag, ctx).panels).toHaveLength(1);
    const merged = step(mergeState, { type: 'pointer-up', pointer: 2, point: overTarget }, ctx);
    expect(committedBoard(merged.effects)!.panels).toHaveLength(1);
    expect(committedBoard(merged.effects)!.panels[0]!.parts).toHaveLength(2);
  });

  it('delays intra-panel part reordering by reorderDelay before pushing sibling parts aside', () => {
    const board: Board = {
      panels: [
        makePanel('p1', 0.2, 0.2, [makePart('a', 'action:undo', 0, 0, 1, 1), makePart('b', 'action:redo', 1, 0, 1, 1)])
      ]
    };
    const ctx = makeContext(board);
    const entries = visiblePanels(pitch, board, undefined, true, view);
    const origin = entries[0]!.frame.origin;

    let state = step(
      idle(),
      {
        type: 'press-part',
        pointer: 1,
        point: { x: origin.x + 10, y: origin.y + 10 },
        panel: board.panels[0]!,
        part: board.panels[0]!.parts[0]!,
        origin,
        elementRect: { left: origin.x, top: origin.y, width: 28, height: 28 }
      },
      ctx
    ).state;

    // Move directly over sibling part 'b' -> waits reorderDelay without moving 'b' yet.
    const overB = { x: origin.x + pitch + 10, y: origin.y + 10 };
    const moved = step(state, { type: 'pointer-move', pointer: 1, point: overB }, ctx);
    state = moved.state;
    expect(state.pending).toMatchObject({ delayMs: reorderDelay });
    expect(findPart(shownBoard(board, state.drag, ctx), 'b')?.part.cell).toEqual({ column: 1, row: 0 });

    // Resting on the same spot keeps the running wait rather than restarting it.
    const rested = step(state, { type: 'pointer-move', pointer: 1, point: { x: overB.x + 1, y: overB.y } }, ctx);
    expect(rested.state.pending).toBe(state.pending);

    // Once reorderDelay fires, settled catches up and pushes 'b'.
    const settled = step(state, { type: 'dwell-timeout', key: state.pending!.key }, ctx);
    expect(findPart(shownBoard(board, settled.state.drag, ctx), 'b')?.part.cell).not.toEqual({ column: 1, row: 0 });
  });

  it('supports band multi-select, selecting a tapped part alone, and clearing selection on bare tap', () => {
    const board: Board = {
      panels: [
        makePanel('p1', 0.1, 0.1, [
          makePart('a', 'action:undo', 0, 0, 1, 1),
          makePart('b', 'action:redo', 1, 0, 1, 1),
          makePart('c', 'action:fill', 2, 0, 1, 1)
        ])
      ]
    };
    const ctx = makeContext(board);
    const entries = visiblePanels(pitch, board, undefined, true, view);
    const origin = entries[0]!.frame.origin;

    // Band drag covering 'a' and 'b'.
    let state = step(
      idle(),
      { type: 'press-board', pointer: 1, button: 0, point: { x: origin.x - 10, y: origin.y - 10 } },
      ctx
    ).state;
    expect(state.drag?.type).toBe('select');
    state = step(
      state,
      { type: 'pointer-move', pointer: 1, point: { x: origin.x + pitch + 20, y: origin.y + 20 } },
      ctx
    ).state;
    expect([...activeSelection(state.selected, state.drag, entries, pitch)]).toEqual(['a', 'b']);

    state = step(
      state,
      { type: 'pointer-up', pointer: 1, point: { x: origin.x + pitch + 20, y: origin.y + 20 } },
      ctx
    ).state;
    expect([...state.selected]).toEqual(['a', 'b']);

    // A tap on unselected 'c' selects it alone.
    const onC = { x: origin.x + pitch * 2 + 10, y: origin.y + 10 };
    state = step(
      state,
      {
        type: 'press-part',
        pointer: 3,
        point: onC,
        panel: board.panels[0]!,
        part: board.panels[0]!.parts[2]!,
        origin,
        elementRect: { left: origin.x + pitch * 2, top: origin.y, width: 28, height: 28 }
      },
      ctx
    ).state;
    state = step(state, { type: 'pointer-up', pointer: 3, point: onC }, ctx).state;
    expect([...state.selected]).toEqual(['c']);

    // Tap on bare drawing clears selection and closes open swatch panel.
    state = step(state, { type: 'press-board', pointer: 2, button: 0, point: { x: 800, y: 600 } }, ctx).state;
    const tapUp = step(state, { type: 'pointer-up', pointer: 2, point: { x: 801, y: 601 } }, ctx);
    expect(tapUp.state.selected.size).toBe(0);
    expect(tapUp.effects).toContainEqual({ type: 'open-panel', owner: undefined });
  });

  it('opens spawn menu on long press or context menu, and drops tapped spawn part at spawnAt', () => {
    const board: Board = { panels: [] };
    const ctx = makeContext(board);

    // Press bare board -> arms long press.
    const pressed = step(idle(), { type: 'press-board', pointer: 1, button: 0, point: { x: 300, y: 240 } }, ctx);
    expect(pressed.state.press).toEqual({ pointer: 1, start: { x: 300, y: 240 } });

    // Moving >= tapDistance cancels long press.
    const moved = step(pressed.state, { type: 'pointer-move', pointer: 1, point: { x: 320, y: 240 } }, ctx);
    expect(moved.state.press).toBeUndefined();

    // Stationary hold opens spawn menu and drops the band drag.
    const timedOut = step(pressed.state, { type: 'long-press-timeout', pointer: 1 }, ctx);
    expect(timedOut.state.drag).toBeUndefined();
    expect(timedOut.state.spawn).toEqual({ at: { x: 300, y: 240 }, held: 1 });

    // Tapping a part in the spawn menu places it at spawnAt and closes the menu.
    const lifted = step(
      timedOut.state,
      {
        type: 'start-new-part',
        pointer: 2,
        point: { x: 360, y: 280 },
        kind: 'action:undo',
        elementRect: { left: 340, top: 260, width: 40, height: 40 },
        spawnAt: { x: 300, y: 240 }
      },
      ctx
    );
    const tapped = step(lifted.state, { type: 'pointer-up', pointer: 2, point: { x: 361, y: 281 } }, ctx);
    expect(tapped.state.spawn).toBeUndefined();
    const placed = committedBoard(tapped.effects)!;
    expect(placed.panels).toHaveLength(1);
    expect(placed.panels[0]!.parts[0]!.kind).toBe('action:undo');

    // Context menu key opens spawn menu directly and cancels any held press/drag.
    const rightClicked = step(pressed.state, { type: 'open-spawn-menu', point: { x: 400, y: 300 } }, ctx);
    expect(rightClicked.state.drag).toBeUndefined();
    expect(rightClicked.state.spawn).toEqual({ at: { x: 400, y: 300 }, held: 1 });
  });

  it('drags, clamps, persists, and cancels the floating Edit bar', () => {
    const board: Board = { panels: [] };
    const ctx = makeContext(board);
    let state = idle({ editBarPos: { x: 256, y: 192 } });

    // Drag edit bar toward top-left -> clamps inside safeArea with 8px margin.
    state = step(state, { type: 'start-edit-bar-drag', pointer: 1, button: 0, point: { x: 300, y: 200 } }, ctx).state;
    state = step(state, { type: 'pointer-move', pointer: 1, point: { x: -500, y: -500 } }, ctx).state;
    expect(state.editBarPos).toEqual({ x: 8, y: 8 });

    // Escape mid-bar-drag restores origin without saving.
    const cancelled = step(state, { type: 'escape' }, ctx);
    expect(cancelled.handled).toBe(true);
    expect(cancelled.state.editBarPos).toEqual({ x: 256, y: 192 });
    expect(cancelled.effects).toEqual([]);

    // Drag and release saves normalized fraction.
    state = step(
      cancelled.state,
      { type: 'start-edit-bar-drag', pointer: 2, button: 0, point: { x: 300, y: 200 } },
      ctx
    ).state;
    state = step(state, { type: 'pointer-move', pointer: 2, point: { x: 460, y: 320 } }, ctx).state;
    const finished = step(state, { type: 'pointer-up', pointer: 2, point: { x: 460, y: 320 } }, ctx);
    expect(finished.state.editBarPos).toEqual({ x: 416, y: 312 });
    expect(finished.effects).toContainEqual({
      type: 'save-edit-bar-pos',
      fraction: { x: 416 / view.width, y: 312 / view.height }
    });
  });

  it('lifts parts from external surfaces (studio ref) outside edit mode, supporting cancel on discard or drop on board', () => {
    const board: Board = { panels: [] };
    const ctx = makeContext(board, { editing: false, catalogOpen: false });

    // Lift flow setting from Brush Studio -> drop over discard cancels cleanly.
    let state = step(
      idle(),
      {
        type: 'start-new-part',
        pointer: 1,
        point: { x: 20, y: 200 },
        kind: 'value:brush:flow',
        span: { columns: 4, rows: 1 },
        elementRect: { left: 10, top: 180, width: 40, height: 40 }
      },
      ctx
    ).state;
    state = step(state, { type: 'pointer-move', pointer: 1, point: { x: 480, y: 28 } }, ctx).state;
    const discarded = step(state, { type: 'pointer-up', pointer: 1, point: { x: 480, y: 28 } }, ctx);
    expect(committedBoard(discarded.effects)).toBeUndefined();
    expect(discarded.effects).not.toContainEqual({ type: 'close-catalog' });

    // Lift again -> drop on board commits new panel with the lifted part and closes catalog.
    state = step(
      idle(),
      {
        type: 'start-new-part',
        pointer: 2,
        point: { x: 20, y: 200 },
        kind: 'value:brush:flow',
        span: { columns: 4, rows: 1 },
        elementRect: { left: 10, top: 180, width: 40, height: 40 }
      },
      ctx
    ).state;
    state = step(state, { type: 'pointer-move', pointer: 2, point: { x: 500, y: 400 } }, ctx).state;
    const dropped = step(state, { type: 'pointer-up', pointer: 2, point: { x: 500, y: 400 } }, ctx);
    expect(dropped.effects).toContainEqual({ type: 'close-catalog' });
    const next = committedBoard(dropped.effects)!;
    expect(next.panels).toHaveLength(1);
    expect(next.panels[0]!.parts[0]).toMatchObject({ kind: 'value:brush:flow', span: { columns: 4, rows: 1 } });
  });

  it('reopens the swatch panel a carried swatch closed when Escape cancels the drag', () => {
    const board: Board = {
      panels: [
        makePanel('main', 0.1, 0.1, [
          makePart('swatch-1', 'color:swatch', 0, 0, 1, 1),
          makePart('b', 'action:redo', 1, 0, 1, 1)
        ]),
        makePanel('owned-1', 0, 0, [makePart('hex-1', 'color:hex', 0, 0, 2, 1)], { owner: 'swatch-1' })
      ]
    };
    const open = makeContext(board, { openPanel: 'swatch-1' });
    const origin = visiblePanels(pitch, board, 'swatch-1', true, view).find((entry) => entry.panel.id === 'main')!.frame
      .origin;

    let state = step(
      idle(),
      {
        type: 'press-part',
        pointer: 1,
        point: { x: origin.x + 10, y: origin.y + 10 },
        panel: board.panels[0]!,
        part: board.panels[0]!.parts[0]!,
        origin,
        elementRect: { left: origin.x, top: origin.y, width: 28, height: 28 }
      },
      open
    ).state;
    const carried = step(state, { type: 'pointer-move', pointer: 1, point: { x: 600, y: 450 } }, open);
    expect(carried.effects).toContainEqual({ type: 'open-panel', owner: undefined });
    state = carried.state;

    const escaped = step(state, { type: 'escape' }, makeContext(board, { openPanel: undefined }));
    expect(escaped.handled).toBe(true);
    expect(escaped.state.drag).toBeUndefined();
    expect(escaped.effects).toEqual([{ type: 'open-panel', owner: 'swatch-1' }]);
  });

  it('leaves a panel someone else changed during the drag alone on Escape', () => {
    const board: Board = {
      panels: [
        makePanel('main', 0, 0, [makePart('a', 'action:undo', 0, 0, 1, 1), makePart('b', 'action:redo', 1, 0, 1, 1)]),
        makePanel('owned-1', 2, 0, [makePart('hex-1', 'color:hex', 0, 0, 2, 1)], { owner: 'swatch-1' })
      ]
    };
    const open = makeContext(board, { openPanel: 'swatch-1' });
    const origin = visiblePanels(pitch, board, 'swatch-1', true, view).find((entry) => entry.panel.id === 'main')!.frame
      .origin;

    let state = step(
      idle(),
      {
        type: 'press-part',
        pointer: 1,
        point: { x: origin.x + 10, y: origin.y + 10 },
        panel: board.panels[0]!,
        part: board.panels[0]!.parts[0]!,
        origin,
        elementRect: { left: origin.x, top: origin.y, width: 28, height: 28 }
      },
      open
    ).state;
    const carried = step(state, { type: 'pointer-move', pointer: 1, point: { x: 600, y: 450 } }, open);
    expect(carried.effects).not.toContainEqual(expect.objectContaining({ type: 'open-panel' }));
    state = carried.state;

    const escaped = step(state, { type: 'escape' }, makeContext(board, { openPanel: undefined }));
    expect(escaped.state.drag).toBeUndefined();
    expect(escaped.effects).toEqual([]);
  });

  it('closes the spawn menu a part came from when Escape cancels its drag', () => {
    const ctx = makeContext({ panels: [] });
    const at = { x: 300, y: 240 };
    let state = step(
      idle({ spawn: { at } }),
      {
        type: 'start-new-part',
        pointer: 2,
        point: { x: 360, y: 280 },
        kind: 'action:undo',
        elementRect: { left: 340, top: 260, width: 40, height: 40 },
        spawnAt: at
      },
      ctx
    ).state;
    state = step(state, { type: 'pointer-move', pointer: 2, point: { x: 600, y: 450 } }, ctx).state;

    const escaped = step(state, { type: 'escape' }, ctx);
    expect(escaped.state.drag).toBeUndefined();
    expect(escaped.state.spawn).toBeUndefined();
    expect(escaped.effects).toEqual([]);
  });

  it('ignores a second pointer attempting to hijack an active drag', () => {
    const board: Board = {
      panels: [
        makePanel('p1', 0.1, 0.1, [makePart('a', 'action:undo', 0, 0, 1, 1), makePart('b', 'action:redo', 1, 0, 1, 1)])
      ]
    };
    const ctx = makeContext(board);

    let state = step(
      idle(),
      {
        type: 'press-part',
        pointer: 1,
        point: { x: 110, y: 85 },
        panel: board.panels[0]!,
        part: board.panels[0]!.parts[0]!,
        origin: { x: 102, y: 76 },
        elementRect: { left: 102, top: 76, width: 28, height: 28 }
      },
      ctx
    ).state;
    state = step(state, { type: 'pointer-move', pointer: 1, point: { x: 10, y: 400 } }, ctx).state;

    // Second pointer tries to start dragging 'b' -> rejected.
    const hijack = step(
      state,
      {
        type: 'press-part',
        pointer: 2,
        point: { x: 140, y: 85 },
        panel: board.panels[0]!,
        part: board.panels[0]!.parts[1]!,
        origin: { x: 102, y: 76 },
        elementRect: { left: 134, top: 76, width: 28, height: 28 }
      },
      ctx
    );
    expect(hijack.handled).toBe(false);
    expect(hijack.state.drag?.pointer).toBe(1);
    expect(hijack.state.drag?.type === 'part' && hijack.state.drag.id).toBe('a');
  });

  it('drags an owned swatch panel by its rim to update its cell offset and restores board on pointer-cancel', () => {
    const board: Board = {
      panels: [
        makePanel('main', 0.1, 0.1, [makePart('swatch-1', 'color:swatch', 0, 0, 2, 2)]),
        makePanel('owned-1', 0, 0, [makePart('hex-1', 'color:hex', 0, 0, 2, 1)], { owner: 'swatch-1' })
      ]
    };
    const ctx = makeContext(board, { openPanel: 'swatch-1' });
    const entries = visiblePanels(pitch, board, 'swatch-1', true, view);
    const ownedEntry = entries.find((entry) => entry.panel.id === 'owned-1')!;

    let state = step(
      idle(),
      {
        type: 'press-panel-rim',
        pointer: 1,
        button: 0,
        point: { x: ownedEntry.frame.origin.x + 2, y: ownedEntry.frame.origin.y + 2 },
        panel: ownedEntry.panel,
        origin: ownedEntry.frame.origin
      },
      ctx
    ).state;
    expect(state.drag?.type).toBe('panel');
    expect(state.drag?.type === 'panel' && state.drag.owned).toBeDefined();

    state = step(
      state,
      {
        type: 'pointer-move',
        pointer: 1,
        point: { x: ownedEntry.frame.origin.x + 2 + pitch * 3, y: ownedEntry.frame.origin.y + 2 + pitch }
      },
      ctx
    ).state;

    // pointer-cancel aborts the drag without committing.
    const cancelled = step(state, { type: 'pointer-cancel', pointer: 1 }, ctx);
    expect(cancelled.state.drag).toBeUndefined();
    expect(committedBoard(cancelled.effects)).toBeUndefined();

    // Dragging and releasing commits the updated cell offset on the owned panel.
    const dropped = step(
      state,
      {
        type: 'pointer-up',
        pointer: 1,
        point: { x: ownedEntry.frame.origin.x + 2 + pitch * 3, y: ownedEntry.frame.origin.y + 2 + pitch }
      },
      ctx
    );
    const updatedOwned = committedBoard(dropped.effects)!.panels.find((panel) => panel.id === 'owned-1')!;
    expect(updatedOwned.offset).toBeDefined();
  });

  it('requires joinDelay dwell for a foreign part to expand another panel and resets dwell on drift', () => {
    const board: Board = {
      panels: [
        makePanel('source', 0.1, 0.1, [
          makePart('a', 'action:undo', 0, 0, 1, 1),
          makePart('b', 'action:redo', 1, 0, 1, 1)
        ]),
        makePanel('foreign', 0.5, 0.3, [makePart('c', 'action:fill', 0, 0, 1, 1)])
      ]
    };
    const ctx = makeContext(board);
    const entries = visiblePanels(pitch, board, undefined, true, view);
    const sourceOrigin = entries.find((entry) => entry.panel.id === 'source')!.frame.origin;
    const foreignEntry = entries.find((entry) => entry.panel.id === 'foreign')!;

    let state = step(
      idle(),
      {
        type: 'press-part',
        pointer: 1,
        point: { x: sourceOrigin.x + 10, y: sourceOrigin.y + 10 },
        panel: board.panels[0]!,
        part: board.panels[0]!.parts[0]!,
        origin: sourceOrigin,
        elementRect: { left: sourceOrigin.x, top: sourceOrigin.y, width: 28, height: 28 }
      },
      ctx
    ).state;

    // Move onto foreign panel -> waits on a part-join dwell and highlights foreign panel without merging yet.
    const hover1 = { x: foreignEntry.frame.rect.left + 8, y: foreignEntry.frame.rect.top + 8 };
    const firstMove = step(state, { type: 'pointer-move', pointer: 1, point: hover1 }, ctx);
    state = firstMove.state;
    expect(joinHoverTarget(state.drag)).toBe('foreign');
    expect(state.pending).toMatchObject({ key: 'part-join:foreign', delayMs: joinDelay });

    // Drifting >= 0.5 * pitch restarts the dwell: a new wait from the new point.
    const hover2 = { x: hover1.x + pitch * 0.6, y: hover1.y };
    const drifted = step(state, { type: 'pointer-move', pointer: 1, point: hover2 }, ctx);
    state = drifted.state;
    expect(state.pending).not.toBe(firstMove.state.pending);
    expect(state.pending).toMatchObject({ key: 'part-join:foreign', origin: hover2 });

    // Firing dwell-timeout unlocks the foreign panel join and commits on drop.
    state = step(state, { type: 'dwell-timeout', key: 'part-join:foreign' }, ctx).state;
    const dropped = step(state, { type: 'pointer-up', pointer: 1, point: hover2 }, ctx);
    const committed = committedBoard(dropped.effects)!;
    expect(committed.panels.find((panel) => panel.id === 'foreign')!.parts.map((part) => part.id)).toContain('a');
  });

  it('carries a multi-part selection block across panels and lands it as one panel', () => {
    const board: Board = {
      panels: [
        makePanel('p1', 0.1, 0.1, [
          makePart('a', 'action:undo', 0, 0, 1, 1),
          makePart('b', 'action:redo', 1, 0, 1, 1),
          makePart('c', 'action:fill', 2, 0, 1, 1)
        ])
      ]
    };
    const ctx = makeContext(board);
    const entries = visiblePanels(pitch, board, undefined, true, view);
    const origin = entries[0]!.frame.origin;

    // Select subset {'a', 'b'} and press 'a' to carry the selection block.
    let state = step(
      idle({ selected: new Set(['a', 'b']) }),
      {
        type: 'press-part',
        pointer: 1,
        point: { x: origin.x + 10, y: origin.y + 10 },
        panel: board.panels[0]!,
        part: board.panels[0]!.parts[0]!,
        origin,
        elementRect: { left: origin.x, top: origin.y, width: 28, height: 28 }
      },
      ctx
    ).state;
    expect(state.drag?.type).toBe('part');
    expect(state.drag?.type === 'part' && state.drag.block?.parts.map((part) => part.id)).toEqual(['a', 'b']);

    // Move to open space and drop -> creates a new panel with both parts while 'c' stays in 'p1'.
    state = step(state, { type: 'pointer-move', pointer: 1, point: { x: 600, y: 450 } }, ctx).state;
    const dropped = step(state, { type: 'pointer-up', pointer: 1, point: { x: 600, y: 450 } }, ctx);
    const committed = committedBoard(dropped.effects)!;
    expect(committed.panels).toHaveLength(2);
    expect(committed.panels.find((panel) => panel.id === 'p1')!.parts.map((part) => part.id)).toEqual(['c']);
    expect([...dropped.state.selected]).toEqual(['a', 'b']);
  });
});

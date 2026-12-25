// @vitest-environment jsdom
import { createEffect, createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Board, type Panel, type Part } from '../board';
import type { BoardStore, WorkspaceControls } from '../workspaces';
import { photoshopBoard } from '../workspaces';
import { createBoardDebugGestures } from './boardDebugGestures';
import { createBoardInteraction, type BoardInteractionOptions } from './createBoardInteraction';

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe('createBoardInteraction', () => {
  it('hides the edit hint with the first selection and remembers it across boards', () => {
    const board = setup(twoPartBoard());
    const gestures = createBoardDebugGestures(board.interaction.debug!);
    const seen: boolean[][] = [];
    const stop = createRoot((dispose) => {
      createEffect(
        () => [board.interaction.selection().size > 0, board.interaction.hinted()],
        (state) => {
          seen.push([...state]);
        }
      );
      return dispose;
    });
    flush();
    gestures.select('a');
    flush();
    gestures.select(null);
    flush();
    expect(seen).toEqual([
      [false, false],
      [true, true],
      [false, true]
    ]);
    stop();
    board.dispose();

    const reopened = setup(twoPartBoard());
    expect(reopened.interaction.hinted()).toBe(true);
    reopened.dispose();
  });

  it.each(['pen', 'mouse', 'touch'])(
    'commits the last highlighted set on %s release even after a stale final coordinate',
    (pointerType) => {
      const b = setup(photoshopBoard);
      flush();
      const { surfaceProps, selection } = b.interaction;
      const start = { ...press(480, 340), pointerType } as PointerEvent;
      flush(() => surfaceProps.onPointerDown(start));
      flush(() =>
        surfaceProps.onPointerMove({
          ...start,
          clientX: 1,
          clientY: 2,
          type: 'pointermove',
          buttons: 1
        } as PointerEvent)
      );
      const highlighted = [...selection()];
      expect(highlighted).toHaveLength(14);
      flush(() => surfaceProps.onPointerUp({ ...start, clientX: 54, clientY: 20, type: 'pointerup' } as PointerEvent));
      expect([...selection()]).toEqual(highlighted);
      expect(b.committed).toHaveLength(0);
      b.dispose();
    }
  );
  it('ignores a second contact and cancels a carry on Escape, pointer cancellation or workspace change', () => {
    const b = setup(twoPartBoard());
    flush();
    const { surfaceProps, visible, lifted } = b.interaction;
    const before = visible();
    for (const cancel of [
      pressEscape,
      () => surfaceProps.onPointerCancel({ ...press(300, 300), type: 'pointercancel' } as PointerEvent),
      b.switchWorkspace
    ]) {
      flush(() => surfaceProps.onPointerDown(press(115, 90)));
      flush(() => surfaceProps.onPointerMove({ ...press(300, 300), type: 'pointermove' } as PointerEvent));
      flush(() => surfaceProps.onPointerDown({ ...press(155, 90), pointerId: 2 } as PointerEvent));
      expect(lifted()?.pressed).toBe('a');
      expect(visible()).toBe(before);
      flush(cancel);
      flush(() => surfaceProps.onPointerUp({ ...press(400, 400), type: 'pointerup' } as PointerEvent));
      expect(lifted()).toBeUndefined();
      expect(b.committed).toHaveLength(0);
    }
    b.dispose();
  });
  it('returns a drag to its starting point without rewriting the saved board', () => {
    const b = setup(photoshopBoard);
    flush();
    const { surfaceProps, visible } = b.interaction;
    const before = visible();
    flush(() => surfaceProps.onPointerDown(press(950, 390)));
    flush(() => surfaceProps.onPointerMove({ ...press(360, 250), type: 'pointermove' } as PointerEvent));
    expect(visible()).toBe(before);
    flush(() => surfaceProps.onPointerUp({ ...press(950, 390), type: 'pointerup' } as PointerEvent));
    expect(b.committed).toHaveLength(0);
    b.dispose();
  });
  it('long press opens the spawn menu only until the gesture leaves its tap threshold', () => {
    vi.useFakeTimers();
    const b = setup(twoPartBoard());
    flush();
    const { surfaceProps, spawn } = b.interaction;
    flush(() => surfaceProps.onPointerDown(press(400, 200)));
    flush(() => vi.advanceTimersByTime(500));
    expect(spawn()?.held).toBe(1);
    flush(b.interaction.closeSpawnMenu);
    flush(() => surfaceProps.onPointerDown(press(400, 200)));
    flush(() => surfaceProps.onPointerMove({ ...press(450, 220), type: 'pointermove' } as PointerEvent));
    flush(() => vi.advanceTimersByTime(500));
    expect(spawn()).toBeUndefined();
    b.dispose();
  });

  it('puts a dragged part away when released over the discard capsule without reading stale drag state', () => {
    const b = setup(twoPartBoard());
    flush();
    const zone = document.createElement('div');
    zone.getBoundingClientRect = () => new DOMRect(420, 8, 180, 44);
    b.interaction.setDiscardZone(zone);
    flush();
    const { surfaceProps } = b.interaction;
    flush(() => surfaceProps.onPointerDown(press(115, 90)));
    flush(() => surfaceProps.onPointerMove({ ...press(500, 24), type: 'pointermove' } as PointerEvent));
    flush(() => surfaceProps.onPointerUp({ ...press(500, 24), type: 'pointerup' } as PointerEvent));
    expect(b.committed).toHaveLength(1);
    expect(b.committed[0]!.panels.flatMap((p) => p.parts.map((part) => part.id))).toEqual(['b']);
    b.dispose();
  });

  it('keeps the automatic Edit bar y-position steady while moving board parts during an edit session', () => {
    const b = setup(photoshopBoard);
    flush();
    const beforeY = b.interaction.editBarPos().y;
    expect(beforeY).toBeGreaterThan(10);
    // Remove all top-row parts; the bar should stay at its session y instead of jumping mid-edit.
    flush(() =>
      b.interaction.debug!.putAwayParts(
        new Set(['ps-menu', 'ps-file', 'ps-brushes', 'ps-brush-settings', 'ps-size', 'ps-opacity', 'ps-undo', 'ps-redo'])
      )
    );
    expect(b.interaction.editBarPos().y).toBe(beforeY);
    b.dispose();
  });

  it('auto-dismisses an open owned panel on outside canvas pointerdown in live mode, but keeps it for owned or keeps-panel targets', () => {
    const b = setup(twoPartBoard(), { editing: false, open: 'a' });

    // Inside an owned panel keeps openPanel open.
    const ownedPanel = document.createElement('div');
    ownedPanel.setAttribute('data-owned', '');
    const ownedChild = document.createElement('button');
    ownedPanel.append(ownedChild);
    document.body.append(ownedPanel);
    ownedChild.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    flush();
    expect(b.open()).toBe('a');

    // Inside a nested popover marked data-keeps-panel keeps openPanel open.
    const nestedPopover = document.createElement('div');
    nestedPopover.setAttribute('data-keeps-panel', '');
    const nestedBtn = document.createElement('button');
    nestedPopover.append(nestedBtn);
    document.body.append(nestedPopover);
    nestedBtn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    flush();
    expect(b.open()).toBe('a');

    // Pressing the open canvas dismisses openPanel without consuming the event.
    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    const canvasPress = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
    canvas.dispatchEvent(canvasPress);
    flush();
    expect(b.open()).toBeUndefined();
    expect(canvasPress.defaultPrevented).toBe(false);

    ownedPanel.remove();
    nestedPopover.remove();
    canvas.remove();
    b.dispose();
  });
});
/** Makes the interaction over `initial` in edit mode, recording committed boards. */
function setup(initial: Board, options: { editing?: boolean; open?: string } = {}) {
  return createRoot((dispose) => {
    const [board, setBoard] = createSignal(initial);
    let latest = initial;
    const committed: Board[] = [];
    const store: BoardStore = {
      board,
      latest: () => latest,
      set: (next) => {
        latest = next;
        committed.push(next);
        setBoard(next);
      },
      reset: () => {}
    };
    const [active, setActive] = createSignal('custom');
    const workspaces = { active } as unknown as WorkspaceControls;
    const session = {
      host: { size: () => ({ width: 1024, height: 768 }) }
    } as unknown as BoardInteractionOptions['session'];
    const [open, setOpen] = createSignal(options.open);
    const interaction = createBoardInteraction({
      board: store,
      workspaces: () => workspaces,
      kits: {} as BoardInteractionOptions['kits'],
      session,
      editing: () => options.editing ?? true,
      catalog: () => undefined,
      openPanel: open,
      onOpenPanel: setOpen,
      onCloseCatalog: () => {}
    });
    return { interaction, committed, open, switchWorkspace: () => setActive('photoshop'), dispose };
  });
}

function twoPartBoard(): Board {
  const part = (id: string, column: number): Part => ({
    id,
    kind: 'action:undo',
    cell: { column, row: 0 },
    span: { columns: 1, rows: 1 }
  });
  const panel: Panel = { id: 'p1', at: { x: 0.1, y: 0.1 }, parts: [part('a', 0), part('b', 1)] };
  return { panels: [panel] };
}

/**
 * A primary press at page (`x`, `y`) on an element whose page rect starts at `corner` (the press point by default), as
 * the board's press handlers receive it.
 */
function press(x: number, y: number, corner = { x, y }): PointerEvent {
  const element = document.createElement('div');
  element.getBoundingClientRect = () => new DOMRect(corner.x, corner.y, 32, 32);
  return {
    pointerId: 1,
    button: 0,
    clientX: x,
    clientY: y,
    currentTarget: element,
    target: element,
    preventDefault: () => {},
    stopPropagation: () => {}
  } as unknown as PointerEvent;
}

function pressEscape() {
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Board, Panel, Part } from '../board';
import type { BoardStore, WorkspaceControls } from '../workspaces';
import { longPressDelay } from './boardInteraction';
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
  it('consumes Escape only while a drag or Edit bar drag is under way', () => {
    const board = setup(twoPartBoard());
    const passed: KeyboardEvent[] = [];
    const record = (event: KeyboardEvent) => passed.push(event);
    window.addEventListener('keydown', record);

    // Idle: Escape reaches the rest of the page.
    pressEscape();
    expect(passed).toHaveLength(1);

    // A band drag on the bare drawing: Escape cancels it and stops there.
    board.interaction.pressBoard(press(900, 700));
    flush();
    expect(board.interaction.drag()?.type).toBe('select');
    pressEscape();
    flush();
    expect(passed).toHaveLength(1);
    expect(board.interaction.drag()).toBeUndefined();

    // An Edit bar drag: Escape puts the bar back where the drag began.
    const origin = board.interaction.editBarPos()!;
    board.interaction.dragEditBar(press(origin.x + 10, origin.y + 10));
    window.dispatchEvent(pointer('pointermove', origin.x + 110, origin.y + 60));
    flush();
    expect(board.interaction.editBarPos()).not.toEqual(origin);
    pressEscape();
    flush();
    expect(passed).toHaveLength(1);
    expect(board.interaction.editBarPos()).toEqual(origin);

    // Idle again: Escape passes.
    pressEscape();
    expect(passed).toHaveLength(2);

    window.removeEventListener('keydown', record);
    board.dispose();
  });

  it('drops a drag on a workspace switch and shows the board as it was, committing nothing', () => {
    const board = setup(twoPartBoard());
    const [entry] = board.interaction.visible();
    const origin = entry!.frame.origin;
    board.interaction.pressPart(
      press(origin.x + 10, origin.y + 10, origin),
      entry!.panel,
      entry!.panel.parts[0]!,
      origin
    );
    flush();
    window.dispatchEvent(pointer('pointermove', 600, 450));
    flush();
    expect(board.interaction.visible()).toHaveLength(2);

    board.switchWorkspace();
    flush();
    expect(board.interaction.drag()).toBeUndefined();
    expect(board.interaction.visible().map((shown) => shown.panel.id)).toEqual(['p1']);
    expect(board.committed).toEqual([]);

    // The drag's pointer no longer reaches the reducer.
    window.dispatchEvent(pointer('pointerup', 600, 450));
    flush();
    expect(board.committed).toEqual([]);
    board.dispose();
  });

  it('stops its long-press and dwell timers on cleanup', () => {
    vi.useFakeTimers();

    // A still press on the bare drawing arms the spawn menu's long press.
    const pressed = setup(twoPartBoard());
    const idle = vi.getTimerCount();
    pressed.interaction.pressBoard(press(900, 700));
    expect(vi.getTimerCount()).toBe(idle + 1);
    pressed.dispose();
    expect(vi.getTimerCount()).toBe(idle);
    vi.advanceTimersByTime(longPressDelay);

    // A part resting over its sibling waits before pushing it aside.
    const lifted = setup(twoPartBoard());
    const [entry] = lifted.interaction.visible();
    const origin = entry!.frame.origin;
    const before = vi.getTimerCount();
    lifted.interaction.pressPart(
      press(origin.x + 10, origin.y + 10, origin),
      entry!.panel,
      entry!.panel.parts[0]!,
      origin
    );
    flush();
    window.dispatchEvent(pointer('pointermove', origin.x + 36 + 10, origin.y + 10));
    expect(vi.getTimerCount()).toBe(before + 1);
    lifted.dispose();
    expect(vi.getTimerCount()).toBe(before);
  });
});

/** Makes the interaction over `initial` in edit mode, recording committed boards. */
function setup(initial: Board) {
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
    const session = { host: { size: () => ({ width: 1024, height: 768 }) } } as unknown as BoardInteractionOptions['session'];
    const interaction = createBoardInteraction({
      board: store,
      workspaces: () => workspaces,
      kits: {} as BoardInteractionOptions['kits'],
      session,
      editing: () => true,
      catalog: () => undefined,
      openPanel: () => undefined,
      onOpenPanel: () => {},
      onCloseCatalog: () => {}
    });
    return { interaction, committed, switchWorkspace: () => setActive('photoshop'), dispose };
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

/** A window pointer event of `type` for pointer 1 at page (`x`, `y`). */
function pointer(type: string, x: number, y: number): Event {
  const event = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  return event;
}

function pressEscape() {
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

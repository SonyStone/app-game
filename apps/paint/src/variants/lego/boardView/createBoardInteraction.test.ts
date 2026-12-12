// @vitest-environment jsdom
import { createEffect, createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { findPart, type Board, type Panel, type Part, type Point } from '../board';
import type { BoardStore, WorkspaceControls } from '../workspaces';
import { createBoardDebugGestures } from './boardDebugGestures';
import { joinDelay, longPressDelay, reorderDelay } from './boardInteraction';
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
    expect(seen).toEqual([[false, false], [true, true], [false, true]]);
    stop();
    board.dispose();

    const reopened = setup(twoPartBoard());
    expect(reopened.interaction.hinted()).toBe(true);
    reopened.dispose();
  });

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

describe('board debug gestures', () => {
  it('matches a pointer drag and dwell, tap, handle resize, and catalog tile drop on the same layout', () => {
    vi.useFakeTimers();
    const fixture = twoPartBoard();
    fixture.panels.push({
      id: 'p2',
      at: { x: 0.5, y: 0.2 },
      parts: [{ id: 'c', kind: 'action:redo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } }]
    });

    const user = setup(fixture);
    const origin = user.interaction.visible()[1]!.frame.origin;
    const pitch = user.interaction.debug!.grid.pitch();
    const drop = { x: origin.x + 16, y: origin.y + 16 };
    pressBoardPart(user, 'a');
    dropAfterDwell(drop);
    const moved = user.committed.at(-1)!;
    expect(findPart(moved, 'a')?.panel.id).toBe('p2');

    const tap = pressBoardPart(user, 'b');
    flush(() => window.dispatchEvent(pointer('pointerup', tap.x, tap.y)));
    const selected = user.interaction.selection();
    const sizable = user.interaction.sizable()!;
    user.interaction.startResize(press(200, 200), sizable.panel.id, sizable.part.id, sizable.part.span);
    flush();
    flush(() => window.dispatchEvent(pointer('pointermove', 200 + 3 * pitch, 200)));
    flush(() => window.dispatchEvent(pointer('pointerup', 200 + 3 * pitch, 200)));
    const resized = user.committed.at(-1)!;
    expect(findPart(resized, 'b')?.part.span.columns).toBe(4);

    user.interaction.startNewPart(press(26, 26, { x: 10, y: 10 }), 'action:lasso');
    flush();
    dropAfterDwell({ x: drop.x + 2 * pitch, y: drop.y });
    const spawned = user.committed.at(-1)!;
    const pointerPart = spawned.panels
      .find(({ id }) => id === 'p2')!
      .parts.find(({ kind }) => kind === 'action:lasso')!;
    expect(pointerPart.cell).toEqual({ column: 2, row: 0 });
    user.dispose();

    const driver = setup(fixture);
    const gestures = createBoardDebugGestures(driver.interaction.debug!);
    expect(gestures.move('a', { panelId: 'p2', cell: { column: 0, row: 0 } })).toEqual({ ok: true });
    expect(driver.committed.at(-1)).toStrictEqual(moved);
    expect(gestures.select('b')).toEqual({ ok: true });
    expect(driver.interaction.selection()).toEqual(selected);
    expect(gestures.resize('b', { columns: 4, rows: 1 })).toEqual({ ok: true });
    expect(driver.committed.at(-1)).toStrictEqual(resized);

    const result = gestures.spawn('action:lasso', { panelId: 'p2', cell: { column: 2, row: 0 } });
    expect(result).toMatchObject({ ok: true, createdPanelId: 'p2', createdPartId: expect.any(String) });
    // Each lift allocates its own ID. Compare everything else in the committed board.
    if (result.ok) {
      expect(driver.committed.at(-1)).toStrictEqual({
        panels: spawned.panels.map((panel) => ({
          ...panel,
          parts: panel.parts.map((part) => (part === pointerPart ? { ...part, id: result.createdPartId } : part))
        }))
      });
    }
    driver.dispose();
  });

  it.each([
    ['free plate', {}],
    ['floating plate', { floating: true }],
    ['dock', { dock: 'left' as const }]
  ] as const)('matches a pointer join of a sole-part plate onto a %s', (_label, targetFlags) => {
    vi.useFakeTimers();
    const fixture = twoPartBoard();
    const source = fixture.panels[0]!;
    const tile = source.parts.pop()!;
    fixture.panels.push({ id: 'target', at: { x: 0.5, y: 0.2 }, parts: [tile], ...targetFlags });

    const user = setup(fixture);
    const target = user.interaction.visible().find(({ panel }) => panel.id === 'target')!;
    const origin = target.frame.origin;
    pressBoardPart(user, 'a');
    dropAfterDwell({ x: origin.x + 16, y: origin.y + 16 });
    const expected = user.committed.at(-1)!;
    expect(findPart(expected, 'a')?.panel.id).toBe('target');
    user.dispose();

    const driver = setup(fixture);
    const gestures = createBoardDebugGestures(driver.interaction.debug!);
    expect(gestures.move('a', { panelId: 'target', cell: { column: 0, row: 0 } })).toEqual({ ok: true });
    expect(driver.committed.at(-1)).toStrictEqual(expected);
    driver.dispose();
  });

  it('selects a one-element array without tapping its folder, including during a move with resize', () => {
    const fixture = twoPartBoard();
    fixture.panels[0]!.parts[0]!.kind = 'color:swatch';
    const driver = setup(fixture);
    const gestures = createBoardDebugGestures(driver.interaction.debug!);
    expect(gestures.select(['a'])).toEqual({ ok: true });
    expect(driver.open()).toBeUndefined();
    expect(gestures.move('a', { cell: { column: 0, row: 0 }, span: { columns: 2, rows: 1 } })).toEqual({ ok: true });
    expect(driver.open()).toBeUndefined();
    expect(gestures.select('a')).toEqual({ ok: true });
    expect(driver.open()).toBe('a');
    driver.dispose();
  });

  it('waits for a same-panel reorder before selecting the moved part for an optional resize', () => {
    const driver = setup(twoPartBoard());
    const gestures = createBoardDebugGestures(driver.interaction.debug!);
    const cell = { column: 1, row: 0 };
    const span = { columns: 3, rows: 1 };
    expect(gestures.move('a', { cell, span })).toEqual({ ok: true });
    expect(driver.committed).toHaveLength(2);
    expect(findPart(driver.committed[0]!, 'a')?.part).toMatchObject({ cell, span: { columns: 1, rows: 1 } });
    expect(findPart(driver.committed[1]!, 'a')?.part).toMatchObject({ cell, span });
    expect(driver.interaction.selection()).toEqual(new Set(['a']));

    expect(gestures.move('a', { cell, span })).toEqual({ ok: true });
    expect(driver.committed).toHaveLength(2);
    driver.dispose();
  });

  it('places a keyboard tile 16 px clear, spawns a debug tile clear of join targets, and returns the panel ID for an empty floating plate', () => {
    const keyboard = setup(twoPartBoard());
    const span = { columns: 2, rows: 1 };
    keyboard.interaction.placeExternalPart('action:fill', span);
    const placed = keyboard.committed.at(-1)!.panels.at(-1)!;
    // Keyboard placement keeps master's 16 px margin from the existing panel and the safe area.
    expect(placed.at.x).toBeCloseTo(0.197265625, 9);
    expect(placed.at.y).toBeCloseTo(0.028645833, 9);
    keyboard.dispose();

    const driver = setup(twoPartBoard());
    const gestures = createBoardDebugGestures(driver.interaction.debug!);
    const spawn = gestures.spawn('action:fill', { span });
    expect(spawn).toMatchObject({ ok: true, createdPartId: expect.any(String), createdPanelId: expect.any(String) });
    if (spawn.ok) {
      const spawned = findPart(driver.committed.at(-1)!, spawn.createdPartId!)?.panel;
      expect(spawned).toMatchObject({ id: spawn.createdPanelId, parts: [{ kind: 'action:fill', span }] });
      // The debug spawn leaves the wider join clearance, so it lands further in than keyboard placement.
      expect(spawned!.at.x).toBeGreaterThan(placed.at.x);
      expect(spawned!.at.y).toBeGreaterThan(placed.at.y);
    }

    const floating = gestures.spawn('floating');
    expect(floating).toEqual({ ok: true, createdPanelId: expect.any(String) });
    if (floating.ok) {
      expect(driver.committed.at(-1)!.panels.at(-1)).toMatchObject({
        id: floating.createdPanelId,
        floating: true,
        parts: []
      });
    }
    driver.dispose();
  });

  it('rejects malformed, hidden, unknown and unreachable targets without committing or taking over another pointer', () => {
    const fixture = twoPartBoard();
    fixture.panels.push({
      ...fixture.panels[0]!,
      id: 'closed',
      owner: 'b',
      parts: [{ ...fixture.panels[0]!.parts[0]!, id: 'hidden' }]
    });
    const driver = setup(fixture);
    const gestures = createBoardDebugGestures(driver.interaction.debug!);
    const error = (code: string) => ({ ok: false, error: { code } });
    const cell = { column: 0, row: 0 };
    expect(gestures.select('')).toMatchObject(error('invalid_action'));
    expect(gestures.move('a', { cell: { ...cell, column: 0.5 } })).toMatchObject(error('invalid_action'));
    expect(gestures.resize('a', { columns: 0, rows: 1 })).toMatchObject(error('invalid_action'));
    expect(gestures.spawn('action:undo', { panelId: '' })).toMatchObject(error('invalid_action'));
    expect(gestures.spawn('missing')).toMatchObject(error('unknown_kind'));
    expect(gestures.move('a', { panelId: 'missing', cell })).toMatchObject(error('unknown_panel'));
    expect(gestures.remove(['a', 'missing'])).toMatchObject(error('unknown_part'));
    expect(gestures.select(['a', 'hidden'])).toMatchObject(error('precondition_failed'));
    expect(gestures.spawn('action:undo', { panelId: 'closed' })).toMatchObject(error('precondition_failed'));
    expect(gestures.move('a', { cell: { column: 40, row: 40 } })).toMatchObject(error('precondition_failed'));
    expect(gestures.resize('a', { columns: 2, rows: 1 })).toMatchObject(error('precondition_failed'));
    expect(driver.interaction.selection().size).toBe(0);

    expect(gestures.select(['a', 'b'])).toEqual({ ok: true });
    expect(gestures.move('a', { cell })).toMatchObject(error('precondition_failed'));
    expect(gestures.select(null)).toEqual({ ok: true });
    pressBoardPart(driver, 'a');
    for (const result of [
      gestures.select('b'),
      gestures.move('b', { cell }),
      gestures.resize('b', { columns: 1, rows: 1 }),
      gestures.spawn('action:redo'),
      gestures.remove('b')
    ]) {
      expect(result).toMatchObject(error('busy'));
    }
    expect(driver.interaction.drag()?.pointer).toBe(1);
    expect(driver.committed).toEqual([]);
    driver.dispose();

    const live = setup(fixture, { editing: false });
    const liveGestures = createBoardDebugGestures(live.interaction.debug!);
    for (const result of [
      liveGestures.select('a'),
      liveGestures.move('a', { cell }),
      liveGestures.resize('a', { columns: 2, rows: 1 }),
      liveGestures.remove('a')
    ]) {
      expect(result).toMatchObject(error('precondition_failed'));
    }
    expect(live.committed).toEqual([]);
    live.dispose();
  });

  it('uses SelectionBar put-away for open folders and preserves unrelated selections on targeted removal', () => {
    const fixture = twoPartBoard();
    const owner = fixture.panels[0]!.parts[0]!;
    owner.kind = 'color:swatch';
    fixture.panels.push({
      id: 'folder',
      owner: owner.id,
      at: { x: 0, y: 0 },
      parts: [{ ...owner, kind: 'action:undo', id: 'child' }]
    });
    const ui = setup(fixture, { open: owner.id });
    flush(() => ui.interaction.debug!.setSelected(new Set([owner.id, 'child'])));
    flush(() => ui.interaction.putAwaySelected());
    const expected = ui.committed.at(-1)!;
    expect(ui.interaction.selection().size).toBe(0);
    expect(ui.open()).toBeUndefined();
    expect(expected.panels.map(({ id }) => id)).toEqual(['p1']);
    ui.dispose();

    const driver = setup(fixture, { open: owner.id });
    const gestures = createBoardDebugGestures(driver.interaction.debug!);
    expect(gestures.select([owner.id, 'child', 'b'])).toEqual({ ok: true });
    expect(gestures.remove(owner.id)).toEqual({ ok: true });
    expect(driver.committed).toEqual([expected]);
    expect(driver.interaction.selection()).toEqual(new Set(['b']));
    expect(driver.open()).toBeUndefined();
    driver.dispose();
  });
});

/** Sends a UI press inside the part's first cell and returns the pointer position for a tap. */
function pressBoardPart(board: ReturnType<typeof setup>, id: string) {
  const entry = board.interaction.visible().find(({ panel }) => panel.parts.some((part) => part.id === id))!;
  const part = entry.panel.parts.find((item) => item.id === id)!;
  const pitch = board.interaction.debug!.grid.pitch();
  const corner = {
    x: entry.frame.origin.x + part.cell.column * pitch,
    y: entry.frame.origin.y + part.cell.row * pitch
  };
  const point = { x: corner.x + 16, y: corner.y + 16 };
  flush(() => board.interaction.pressPart(press(point.x, point.y, corner), entry.panel, part, entry.frame.origin));
  return point;
}

function dropAfterDwell(point: Point) {
  flush(() => window.dispatchEvent(pointer('pointermove', point.x, point.y)));
  flush(() => vi.advanceTimersByTime(joinDelay + reorderDelay + 50));
  flush(() => window.dispatchEvent(pointer('pointerup', point.x, point.y)));
}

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

/** A window pointer event of `type` for pointer 1 at page (`x`, `y`). */
function pointer(type: string, x: number, y: number): Event {
  const event = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  return event;
}

function pressEscape() {
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

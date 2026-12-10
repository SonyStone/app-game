import { flush } from 'solid-js';
import { findPart, maxSpan, type Cell, type Part, type Point, type Span } from '../board';
import { partDefaultSpan, partDefinition } from '../parts';
import { partRect, type VisiblePanelEntry } from './boardGeometry';
import { tapDistance, type BoardInteractionEvent, type PanelDrag, type PartDrag } from './boardInteraction';
import type { createBoardInteraction } from './createBoardInteraction';

type Bridge = NonNullable<ReturnType<typeof createBoardInteraction>['debug']>;

/** A rejected board gesture leaves any pointer that was already active in control. */
type GestureFailure = {
  ok: false;
  error: {
    code: 'invalid_action' | 'busy' | 'precondition_failed' | 'unknown_part' | 'unknown_panel' | 'unknown_kind';
    message: string;
  };
};

/** Spawn returns the committed panel ID and, for a part tile, its new part ID. */
export type BoardGestureResult = { ok: true; createdPanelId?: string; createdPartId?: string } | GestureFailure;

type SpawnTarget = { panelId?: string; cell?: Cell; span?: Span };
type MoveTarget = SpawnTarget & { cell: Cell };

/**
 * Drives the mounted board through its pointer reducer and SelectionBar put-away command. Each dispatch flushes
 * before reading the next preview. Import from the dev-only driver so these gestures stay out of production.
 */
export function createBoardDebugGestures(bridge: Bridge) {
  return { select, move, resize, spawn, remove };

  /** Taps a single ID, including toggling its folder. An array replaces the selection only if every ID is visible. Null clears it. */
  function select(ids: string | readonly string[] | null): BoardGestureResult {
    const selection = normalizeIds(ids === null ? [] : ids);
    if (!selection.ok) {
      return selection;
    }

    const blocked = checkIdle('select parts') ?? checkEditing('select parts');
    if (blocked) {
      return blocked;
    }

    for (const id of selection.ids) {
      const source = visiblePart(id);
      if (!source.ok) {
        return source;
      }

      if (typeof ids === 'string') {
        const { point, drag } = pressPart(source);
        return drag ? release(point) : fail('precondition_failed', `The board refused the tap on "${id}".`);
      }
    }

    flush(() => bridge.setSelected(selection.ids));
    return { ok: true };
  }

  /** Drops a single part onto a panel cell. An optional span resizes the landed part through its handle. */
  function move(id: string, target: MoveTarget): BoardGestureResult {
    if (!isName(id) || !isCell(target?.cell)) {
      return fail('invalid_action', 'Moving a part requires a part ID and an integer column and row.');
    }

    const blocked = checkTarget(target) ?? checkIdle('move parts');
    if (blocked) {
      return blocked;
    }

    const found = findPart(bridge.shown(), id);
    if (!found) {
      return unknownPart(id);
    }

    const panel = targetPanel(target.panelId ?? found.panel.id);
    if (!panel.ok) {
      return panel;
    }

    const outsideEdit = checkEditing('move parts');
    if (outsideEdit) {
      return outsideEdit;
    }

    const source = visiblePart(id);
    if (!source.ok) {
      return source;
    }

    const selected = bridge.selection();
    if (selected.size > 1 && selected.has(id)) {
      return fail('precondition_failed', `Select "${id}" alone before moving it.`);
    }

    const { cell } = target;
    if (
      panel.entry.panel.id !== source.entry.panel.id ||
      cell.column !== source.part.cell.column ||
      cell.row !== source.part.cell.row
    ) {
      const moved = dragPart(source, panel.entry, cell);
      if (!moved.ok) {
        return moved;
      }
    }

    const span = target.span;
    const landed = findPart(bridge.shown(), id)?.part;
    if (span && landed && (span.columns !== landed.span.columns || span.rows !== landed.span.rows)) {
      const selected = select([id]);
      return selected.ok ? resize(id, span) : selected;
    }

    return { ok: true };
  }

  /** Drags the resize handle, which is available only for a single visible selection in edit mode. */
  function resize(id: string, span: Span): BoardGestureResult {
    if (!isName(id) || !isSpan(span)) {
      return fail('invalid_action', `Resizing requires a part ID and integer spans between 1 and ${maxSpan}.`);
    }

    const blocked = checkIdle('resize parts');
    if (blocked) {
      return blocked;
    }

    const source = visiblePart(id);
    if (!source.ok) {
      return source;
    }

    if (bridge.sizable()?.part.id !== id) {
      return fail('precondition_failed', `Select "${id}" alone in edit mode to show its resize handle.`);
    }

    const start = source.part.span;
    const pressed = dispatch({
      type: 'start-resize',
      pointer,
      point: { x: 0, y: 0 },
      panel: source.entry.panel.id,
      id,
      span: start
    });
    if (!pressed.handled) {
      return fail('precondition_failed', `The board refused the resize of "${id}".`);
    }

    const pitch = bridge.grid.pitch();
    return release({ x: (span.columns - start.columns) * pitch, y: (span.rows - start.rows) * pitch });
  }

  /** Drops a catalog tile in live or edit mode, onto a panel or onto a new plate clear of join targets. */
  function spawn(kind: string, target: SpawnTarget = {}): BoardGestureResult {
    if (!isName(kind) || !target || typeof target !== 'object') {
      return fail('invalid_action', 'Spawning requires a part kind and a placement target when provided.');
    }

    const invalid = checkTarget(target);
    if (invalid) {
      return invalid;
    }

    if (kind !== 'floating' && !partDefinition(kind)) {
      return fail('unknown_kind', `Unknown part kind "${kind}".`);
    }

    const blocked = checkIdle('spawn parts');
    if (blocked) {
      return blocked;
    }

    const panel = target.panelId === undefined ? undefined : targetPanel(target.panelId);
    if (panel && !panel.ok) {
      return panel;
    }

    const span = target.span ?? partDefaultSpan(kind);
    const view = bridge.view();
    const entry = panel?.entry;
    const cell = target.cell ?? { column: 0, row: 0 };
    const corner = entry ? cellCorner(entry.frame.origin, cell) : freePanelCorner(span);
    const halfCell = bridge.grid.cell() / 2;
    const offset = tapDistance + 24;
    const point = {
      x: corner.x + halfCell + (corner.x + halfCell - offset >= view.left ? -offset : offset),
      y: corner.y + halfCell
    };

    const started = dispatch({
      type: 'start-new-part',
      pointer,
      point,
      kind,
      span,
      elementRect: { left: point.x - halfCell, top: point.y - halfCell, ...bridge.grid.room(span) }
    });
    const drag = started.state.drag;
    if (!started.handled || drag?.type !== 'part') {
      return fail('precondition_failed', `The board refused to lift "${kind}".`);
    }

    let drop = entry ? targetPoint(drag, entry, cell) : { x: corner.x + drag.grab.x, y: corner.y + drag.grab.y };
    movePointer(drop, Boolean(entry));

    const panelId = entry?.panel.id ?? drag.newPanel;
    const reached = () =>
      kind === 'floating'
        ? !entry && bridge.shown().panels.some((candidate) => candidate.id === panelId && candidate.floating)
        : findPart(bridge.shown(), drag.id)?.panel.id === panelId;

    if (!entry && !reached()) {
      // The discard capsule can cover a free cell. Try the safe area's interior before releasing.
      const area = bridge.boardSafeArea();
      drop = { x: view.left + area.left + area.width / 2, y: view.top + Math.max(area.top + 88, area.height / 2) };
      movePointer(drop, false);
    }

    if (!reached()) {
      return cancel(`Cannot drop "${kind}" on panel "${panelId}" at (${cell.column}, ${cell.row}).`);
    }

    const released = release(drop);
    if (!released.ok) {
      return released;
    }

    return kind === 'floating'
      ? { ok: true, createdPanelId: panelId }
      : { ok: true, createdPanelId: panelId, createdPartId: drag.id };
  }

  /** Puts away visible parts together. A missing or hidden ID rejects the entire command. */
  function remove(ids: string | readonly string[]): BoardGestureResult {
    const removal = normalizeIds(ids);
    if (!removal.ok) {
      return removal;
    }

    if (removal.ids.size === 0) {
      return fail('invalid_action', 'Putting parts away requires at least one part ID.');
    }

    const blocked = checkIdle('remove parts');
    if (blocked) {
      return blocked;
    }

    for (const id of removal.ids) {
      const source = visiblePart(id);
      if (!source.ok) {
        return source;
      }
    }

    const outsideEdit = checkEditing('remove parts');
    if (outsideEdit) {
      return outsideEdit;
    }

    flush(() => bridge.putAwayParts(removal.ids));
    return { ok: true };
  }

  function checkIdle(verb: string) {
    if (bridge.isBusy()) {
      return fail('busy', `Cannot ${verb} while another board gesture is active.`);
    }
  }

  function checkEditing(verb: string) {
    if (!bridge.editing()) {
      return fail('precondition_failed', `Cannot ${verb} outside edit mode.`);
    }
  }

  type VisiblePart = { entry: VisiblePanelEntry; part: Part };

  function visiblePart(id: string): ({ ok: true } & VisiblePart) | GestureFailure {
    const found = findPart(bridge.shown(), id);
    if (!found) {
      return unknownPart(id);
    }

    const entry = bridge.visible().find(({ panel }) => panel.id === found.panel.id);
    const part = entry?.panel.parts.find((candidate) => candidate.id === id);
    if (!entry || !part) {
      return fail('precondition_failed', `Part "${id}" is not currently visible.`);
    }

    return { ok: true, entry, part };
  }

  function targetPanel(id: string): { ok: true; entry: VisiblePanelEntry } | GestureFailure {
    if (!bridge.shown().panels.some((candidate) => candidate.id === id)) {
      return fail('unknown_panel', `Unknown panel "${id}".`);
    }

    const entry = bridge.visible().find(({ panel }) => panel.id === id);
    return entry ? { ok: true, entry } : fail('precondition_failed', `Panel "${id}" is not currently visible.`);
  }

  /** Presses inside the first cell even when the part spans several cells or stretches in a dock. */
  function pressPart({ entry, part }: VisiblePart) {
    const view = bridge.view();
    const origin = entry.frame.origin;
    const elementRect = partRect(bridge.grid.pitch(), part, { x: view.left + origin.x, y: view.top + origin.y });
    const half = bridge.grid.cell() / 2;
    const point = { x: elementRect.left + half, y: elementRect.top + half };
    const pressed = dispatch({ type: 'press-part', pointer, point, panel: entry.panel, part, origin, elementRect });
    return { point, drag: pressed.handled ? pressed.state.drag : undefined };
  }

  function dragPart(source: VisiblePart, target: VisiblePanelEntry, cell: Cell): BoardGestureResult {
    const { drag, point } = pressPart(source);
    if (!drag || (drag.type !== 'part' && drag.type !== 'panel')) {
      return fail('precondition_failed', `The board refused to move "${source.part.id}".`);
    }

    const drop = targetPoint(drag, target, cell);
    if (Math.hypot(drop.x - point.x, drop.y - point.y) < tapDistance) {
      return cancel('The destination is within tap distance of the press.');
    }

    const active = movePointer(drop, true);
    const panelId = target.panel.id;
    const reached =
      active?.type === 'panel'
        ? active.joined?.targetId === panelId && panelId !== source.entry.panel.id
        : active?.type === 'part' && findPart(bridge.shown(), source.part.id)?.panel.id === panelId;
    if (!reached) {
      return cancel(`Cannot drop "${source.part.id}" on panel "${panelId}" at (${cell.column}, ${cell.row}).`);
    }

    return release(drop);
  }

  function targetPoint(drag: PartDrag | PanelDrag, target: VisiblePanelEntry, cell: Cell) {
    const corner = cellCorner(drag.pinned.get(target.panel.id) ?? target.frame.origin, cell);
    return { x: corner.x + drag.grab.x, y: corner.y + drag.grab.y };
  }

  function cellCorner(origin: Point, cell: Cell) {
    const view = bridge.view();
    const pitch = bridge.grid.pitch();
    return { x: view.left + origin.x + cell.column * pitch, y: view.top + origin.y + cell.row * pitch };
  }

  function freePanelCorner(span: Span) {
    const at = bridge.freePanelSpot(span);
    const view = bridge.view();
    return { x: view.left + at.x * view.width, y: view.top + at.y * view.height };
  }

  /** Runs a join or reorder only when the real pointer move armed its dwell timer. */
  function movePointer(point: Point, dwell: boolean) {
    const { state } = dispatch({ type: 'pointer-move', pointer, point });
    return dwell && state.pending ? dispatch({ type: 'dwell-timeout', key: state.pending.key }).state.drag : state.drag;
  }

  function release(point: Point): BoardGestureResult {
    const released = dispatch({ type: 'pointer-up', pointer, point });
    return released.handled ? { ok: true } : cancel('The board refused the pointer release.');
  }

  function cancel(message: string) {
    dispatch({ type: 'escape' });
    return fail('precondition_failed', message);
  }

  function dispatch(event: BoardInteractionEvent) {
    return flush(() => bridge.dispatch(event));
  }
}


function normalizeIds(input: string | readonly string[]): { ok: true; ids: Set<string> } | GestureFailure {
  const ids = typeof input === 'string' ? [input] : input;
  if (!Array.isArray(ids) || ![...ids].every(isName)) {
    return fail('invalid_action', 'Expected a part ID or an array of non-empty part IDs.');
  }

  return { ok: true, ids: new Set(ids) };
}

function checkTarget(target: SpawnTarget) {
  if (target.panelId !== undefined && !isName(target.panelId)) {
    return fail('invalid_action', 'Expected a non-empty panel ID.');
  }

  if (target.cell !== undefined && !isCell(target.cell)) {
    return fail('invalid_action', 'Expected an integer column and row.');
  }

  if (target.span !== undefined && !isSpan(target.span)) {
    return fail('invalid_action', `Expected integer spans between 1 and ${maxSpan}.`);
  }
}

function isName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isCell(value: Cell | undefined) {
  return Number.isInteger(value?.column) && Number.isInteger(value?.row);
}

function isSpan(value: Span) {
  return (
    Number.isInteger(value?.columns) &&
    Number.isInteger(value?.rows) &&
    value.columns >= 1 &&
    value.columns <= maxSpan &&
    value.rows >= 1 &&
    value.rows <= maxSpan
  );
}

function unknownPart(id: string) {
  return fail('unknown_part', `Unknown part "${id}".`);
}

function fail(code: GestureFailure['error']['code'], message: string): GestureFailure {
  return { ok: false, error: { code, message } };
}

/** Dedicated pointer ID for the synchronous driver gesture. */
const pointer = 2_147_483_646;

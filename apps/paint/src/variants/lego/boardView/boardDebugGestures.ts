import { flush } from 'solid-js';
import { findPart, maxSpan, type Cell, type Part, type Point, type Span } from '../board';
import { partDefaultSpan, partDefinition } from '../parts';
import type { VisiblePanelEntry } from '../windows';
import { selectedBlock, type Cargo } from './boardInteraction';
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

/** Translate debug actions into the same immutable drop proposals as pointer release. */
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
        flush(() => bridge.selectPart(id));
        return { ok: true };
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

    const sizable = bridge.sizable();
    if (sizable?.part.id !== id) {
      return fail('precondition_failed', `Select "${id}" alone in edit mode to show its resize handle.`);
    }

    const { dirX, dirY } = sizable.handle;
    const pitch = bridge.grid.pitch();
    const point = {
      x: (span.columns - source.part.span.columns) * pitch * (dirX || 1),
      y: (span.rows - source.part.span.rows) * pitch * (dirY || 1)
    };
    flush(() =>
      bridge.dispatch({
        type: 'resize',
        scene: bridge.scene(),
        pointer: 0,
        start: { x: 0, y: 0 },
        point,
        carried: true,
        entry: source.entry,
        part: source.part,
        dirX,
        dirY
      })
    );
    return { ok: true };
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

    const cargo = bridge.cargo(kind, span);
    const targetCell = target.cell ?? { column: 0, row: 0 };
    const result = send(cargo, panel?.entry, targetCell);
    if (!result.ok) {
      return result;
    }
    const id = cargo.parts[0]?.id;
    return {
      ok: true,
      createdPanelId: (id && findPart(bridge.shown(), id)?.panel.id) || cargo.panelId,
      ...(id && { createdPartId: id })
    };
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

  function dragPart(source: VisiblePart, target: VisiblePanelEntry, cell: Cell) {
    const block = selectedBlock(bridge.scene(), new Set([source.part.id]));
    return send({ ...block, pressed: source.part.id, grab: { x: 0, y: 0 }, panels: [] }, target, cell);
  }
  function send(cargo: Cargo, target: VisiblePanelEntry | undefined, cell: Cell): BoardGestureResult {
    const pitch = bridge.grid.pitch();
    const origin = target?.frame.origin;
    const at: Point = origin
      ? { x: origin.x + cell.column * pitch, y: origin.y + cell.row * pitch }
      : bridge.freeSpot(cargo.span);
    const grab = { x: bridge.grid.cell() / 2, y: bridge.grid.cell() / 2 };
    const point = { x: at.x + grab.x, y: at.y + grab.y };
    if (
      target &&
      !target.frame.regions.some(
        (r) =>
          point.x >= r.left - pitch &&
          point.x <= r.left + r.width + pitch &&
          point.y >= r.top - pitch &&
          point.y <= r.top + r.height + pitch
      )
    ) {
      return fail('precondition_failed', 'Cell lies beyond the visible grid.');
    }
    const committed = flush(() =>
      bridge.dispatch({
        ...cargo,
        type: 'part',
        scene: bridge.scene(),
        pointer: 0,
        start: point,
        point,
        carried: true,
        grab
      })
    );
    return committed ? { ok: true } : fail('precondition_failed', 'Invalid drop target.');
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

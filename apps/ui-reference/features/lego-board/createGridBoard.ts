import { createEventListener } from '@solid-primitives/event-listener';
import { createSignal } from 'solid-js';

/**
 * A board of parts on one cell grid, as LEGO tiles on a plate: every part covers whole cells, no two parts overlap,
 * and placing or growing a part pushes the parts in its way right or down. Headless: it returns props for the elements
 * the caller declares and styles.
 *
 * ```tsx
 * const board = createGridBoard({ columns: 6, rows: 4, parts });
 * <div {...board.board}>
 *   <For each={board.parts()} keyed={(part) => part.id}>{(part) => <div {...board.part(part().id)}>…</div>}</For>
 *   <div {...board.handle} />
 * </div>
 * ```
 *
 * Parts move and resize only while `editing`. A press on a part selects it and lifts it; the pointer then drags it in
 * whole cells, and a press on the selected part's handle sizes it from its top-left cell. Every move computes the
 * layout afresh from the board as the drag began, so moving back puts pushed parts back. A move the board cannot
 * take, because the parts pushed would leave it, keeps the last layout that fitted.
 *
 * The board element carries `--board-columns` and `--board-rows`, each part `--column`, `--row`, `--columns` and
 * `--rows`, so CSS places parts in percentages and a transition on `left`, `top`, `width` and `height` animates every
 * push. A lifted part already sits on the cells it will take, which `landing` also gives, and is drawn under the
 * pointer by `translate`, so a transition on `translate` settles it into place on release. Drags measure the pointer in cells of the board's box on screen at every move, so they stay right while the
 * board is scaled or the page scrolls. Must be created within a Solid owner.
 */
export function createGridBoard<T extends Part>(options: { columns: number; rows: number; parts: readonly T[] }) {
  const size = { columns: options.columns, rows: options.rows };
  const [parts, setParts] = createSignal<readonly T[]>(options.parts);
  const [editing, setEditing] = createSignal(false);
  const [selected, setSelected] = createSignal<string>();
  const [gesture, setGesture] = createSignal<Gesture<T>>();
  const [boardElement, setBoardElement] = createSignal<HTMLElement>();
  const find = (id: string | undefined) => parts().find((part) => part.id === id);

  /** Starts moving or sizing part `id` from a press. */
  const begin = (type: Gesture<T>['type'], id: string, event: PointerEvent) => {
    const element = boardElement();
    const from = find(id);
    if (!editing() || !element || !from || event.button !== 0) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    setSelected(id);
    setGesture({
      type,
      from,
      before: parts(),
      pointerId: event.pointerId,
      start: pointerInCells(element, event, size),
      offset: { x: 0, y: 0 }
    });
  };

  const follow = (event: PointerEvent) => {
    const drag = gesture();
    const element = boardElement();
    if (!drag || !element || event.pointerId !== drag.pointerId) {
      return;
    }

    const at = pointerInCells(element, event, size);
    const delta = { x: at.x - drag.start.x, y: at.y - drag.start.y };
    const steps = { columns: Math.round(delta.x), rows: Math.round(delta.y) };
    const { from } = drag;
    const next =
      drag.type === 'move'
        ? placePart(drag.before, { ...from, cell: clampCell(shift(from.cell, steps), from.span, size) }, size)
        : resizePart(
            drag.before,
            from.id,
            { columns: from.span.columns + steps.columns, rows: from.span.rows + steps.rows },
            size
          );

    if (next) {
      setParts(next);
    }

    // The lifted part sits on its landing cells; the offset draws it back under the pointer.
    const landed = drag.type === 'move' ? ((next ?? parts()).find((part) => part.id === from.id) ?? from) : from;
    const cell = { x: element.offsetWidth / size.columns, y: element.offsetHeight / size.rows };
    setGesture({
      ...drag,
      offset: {
        x: (delta.x - (landed.cell.column - from.cell.column)) * cell.x,
        y: (delta.y - (landed.cell.row - from.cell.row)) * cell.y
      }
    });
  };

  createEventListener(() => (gesture() ? window : undefined), 'pointermove', follow);
  createEventListener(
    () => (gesture() ? window : undefined),
    ['pointerup', 'pointercancel'],
    (event) => {
      if (event.pointerId === gesture()?.pointerId) {
        setGesture(undefined);
      }
    }
  );

  return {
    parts,
    editing,
    /** Turns Edit on or off; leaving it drops the selection. */
    setEditing(on: boolean) {
      setEditing(on);
      if (!on) {
        setSelected(undefined);
        setGesture(undefined);
      }
    },
    selected,
    /** The cells the lifted part will take on release, while one is dragged. */
    landing: () => (gesture()?.type === 'move' ? find(gesture()?.from.id) : undefined),
    /** For the cell area; a press on its free cells drops the selection. */
    board: {
      ref: setBoardElement,
      style: { '--board-columns': size.columns, '--board-rows': size.rows },
      get 'data-editing'() {
        return editing() ? '' : undefined;
      },
      onPointerDown: () => setSelected(undefined)
    },
    /** For part `id`'s element; `data-selected` and `data-lifted` let styles follow its state. */
    part: (id: string) => ({
      get style() {
        const drag = gesture();
        const lifted = drag?.type === 'move' && drag.from.id === id;
        return {
          ...cellStyle(find(id)),
          translate: lifted ? `${drag.offset.x}px ${drag.offset.y}px` : undefined
        };
      },
      get 'data-selected'() {
        return editing() && selected() === id ? '' : undefined;
      },
      get 'data-lifted'() {
        return gesture()?.type === 'move' && gesture()?.from.id === id ? '' : undefined;
      },
      onPointerDown: (event: PointerEvent) => begin('move', id, event)
    }),
    /** For the resize handle, placed on the selected part's bottom-right corner; hidden outside Edit. */
    handle: {
      get hidden() {
        return !editing() || !find(selected()) || gesture()?.type === 'move';
      },
      get style() {
        const part = find(selected());
        return part ? cellStyle({ ...part, cell: shift(part.cell, part.span), span: { columns: 0, rows: 0 } }) : {};
      },
      onPointerDown: (event: PointerEvent) => begin('resize', selected() ?? '', event)
    }
  } as const;
}

/** A part on the board: its top-left cell and the cells it covers. Callers add what it shows. */
export type Part = { id: string; cell: Cell; span: Span };
export type Cell = { column: number; row: number };
export type Span = { columns: number; rows: number };

/** A drag in progress: the part and the board as they were when it began, from which every move starts afresh. */
type Gesture<T extends Part> = {
  type: 'move' | 'resize';
  from: T;
  before: readonly T[];
  /** The pointer that drives it; other pointers, such as a second finger, are ignored. */
  pointerId: number;
  /** Where the press was, in cells from the board's top-left; see `pointerInCells`. */
  start: { x: number; y: number };
  /**
   * Where a lifted part is drawn from its landing cells, in the board's own pixels: the pointer's travel less the
   * cells the part moved, so the part stays under the pointer.
   */
  offset: { x: number; y: number };
};

/**
 * Where `event` points on board `element` of `size` cells, in cells (fractional) from its top-left, as the board shows
 * on screen now.
 */
function pointerInCells(element: HTMLElement, event: PointerEvent, size: Span) {
  const box = element.getBoundingClientRect();
  return {
    x: ((event.clientX - box.left) / box.width) * size.columns,
    y: ((event.clientY - box.top) / box.height) * size.rows
  };
}

/** The way a pushed part moves: only right or down, so a push never moves parts toward the board's start. */
export type Direction = 'right' | 'down';

/**
 * `parts` with `moving` put where it asks (replacing the part of its id) and every part it would overlap pushed
 * clear: `way` picks the direction for each part `moving` overlaps, the shorter one by default, and the parts a pushed
 * part runs into move on the same way. A push that would leave the board goes the other way; `undefined` when neither
 * fits or overlaps remain, so the caller keeps its last layout. Keeps the parts' order.
 */
export function placePart<T extends Part>(
  parts: readonly T[],
  moving: T,
  size: Span,
  way: (part: T, pusher: T) => Direction = shorterWay
): T[] | undefined {
  const placed = new Map(parts.map((part) => [part.id, part]));
  placed.set(moving.id, moving);
  const queue: { id: string; direction?: Direction }[] = [{ id: moving.id }];

  // Pushes only go right or down on a bounded board, so the queue drains; the guard stops a malformed board.
  for (let guard = 0; queue.length > 0; guard++) {
    if (guard > 10_000) {
      return undefined;
    }

    const { id, direction } = queue.shift()!;
    const pusher = placed.get(id)!;
    for (const other of [...placed.values()]) {
      if (other.id === pusher.id || other.id === moving.id || !overlaps(other, pusher)) {
        continue;
      }

      const preferred = direction ?? way(other, pusher);
      const ways: Direction[] = preferred === 'right' ? ['right', 'down'] : ['down', 'right'];
      const toward = ways.find((candidate) => onBoard(pushedCell(other, pusher, candidate), other.span, size));
      if (!toward) {
        return undefined;
      }

      placed.set(other.id, { ...other, cell: pushedCell(other, pusher, toward) });
      queue.push({ id: other.id, direction: toward });
    }
  }

  const result = [...placed.values()];
  return result.some((a, index) => result.slice(index + 1).some((b) => overlaps(a, b))) ? undefined : result;
}

/**
 * `parts` with part `id` grown or shrunk to `span` from its top-left cell, clamped to at least one cell and to the
 * board. Parts in the way move the ways a corner handle drags: right when they lie beside the part's old rows, down
 * when they lie under its old columns, the shorter way when diagonal. `undefined` as for `placePart`.
 */
export function resizePart<T extends Part>(parts: readonly T[], id: string, span: Span, size: Span) {
  const part = parts.find((candidate) => candidate.id === id);
  if (!part) {
    return [...parts];
  }

  const clamped = {
    columns: Math.max(1, Math.min(size.columns - part.cell.column, span.columns)),
    rows: Math.max(1, Math.min(size.rows - part.cell.row, span.rows))
  };
  return placePart(parts, { ...part, span: clamped }, size, (other, grown) => {
    if (bandsMeet(other.cell.row, other.span.rows, part.cell.row, part.span.rows)) {
      return 'right';
    }

    if (bandsMeet(other.cell.column, other.span.columns, part.cell.column, part.span.columns)) {
      return 'down';
    }

    return shorterWay(other, grown);
  });
}

/** `cell` moved so a part of `span` lies wholly on a board of `size`. */
export function clampCell(cell: Cell, span: Span, size: Span): Cell {
  return {
    column: Math.max(0, Math.min(size.columns - span.columns, cell.column)),
    row: Math.max(0, Math.min(size.rows - span.rows, cell.row))
  };
}

/** Whether parts `a` and `b` share a cell. */
export function overlaps(a: Part, b: Part) {
  return (
    bandsMeet(a.cell.column, a.span.columns, b.cell.column, b.span.columns) &&
    bandsMeet(a.cell.row, a.span.rows, b.cell.row, b.span.rows)
  );
}

/** The way `part` gets clear of `pusher` by fewer cells; right on a tie. */
export function shorterWay(part: Part, pusher: Part): Direction {
  const right = pushedCell(part, pusher, 'right').column - part.cell.column;
  const down = pushedCell(part, pusher, 'down').row - part.cell.row;
  return down < right ? 'down' : 'right';
}

/** Where `part` lands when pushed just clear of `pusher` toward `direction`. */
function pushedCell(part: Part, pusher: Part, direction: Direction): Cell {
  return direction === 'right'
    ? { ...part.cell, column: pusher.cell.column + pusher.span.columns }
    : { ...part.cell, row: pusher.cell.row + pusher.span.rows };
}

function onBoard(cell: Cell, span: Span, size: Span) {
  return cell.column + span.columns <= size.columns && cell.row + span.rows <= size.rows;
}

function bandsMeet(start: number, length: number, otherStart: number, otherLength: number) {
  return start < otherStart + otherLength && otherStart < start + length;
}

function shift(cell: Cell, by: { columns: number; rows: number }): Cell {
  return { column: cell.column + by.columns, row: cell.row + by.rows };
}

/** The CSS variables that place `part` on the board, for elements such as the landing spot; none for no part. */
export function cellStyle(part: Part | undefined) {
  return part
    ? { '--column': part.cell.column, '--row': part.cell.row, '--columns': part.span.columns, '--rows': part.span.rows }
    : {};
}

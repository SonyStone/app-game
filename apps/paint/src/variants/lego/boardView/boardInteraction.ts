import {
  canDock,
  cellGap,
  dockedLayout,
  dockedRoom,
  findPart,
  frameAt,
  fromOrigin,
  nearestCell,
  newId,
  ownedFrame,
  ownedPanel,
  panelFrame,
  partData,
  partsBounds,
  pinPanels,
  placeBlock,
  placePart,
  pruneOwned,
  putPanel,
  removePart,
  replacePanel,
  resizePart,
  safeArea,
  spanAfter,
  type Board,
  type Cell,
  type DockSide,
  type Panel,
  type Part,
  type Point,
  type Rect,
  type Span,
  type StretchResolver
} from '../board';
import { unpackKit, type Kit } from '../kits';
import { canDropParts, openChain, visiblePanels } from '../windows';
import {
  bandRect,
  clampEditBar,
  computeGrabOffset,
  computeInitialEditBarSpot,
  insideRect,
  overlap,
  partRect,
  pointerTarget,
  resolveDockPreview,
  selectedWholePanel,
  selectionBlock,
  selectionRect,
  toggleDockPanelBoard,
  toViewPoint,
  type BoardViewMetrics,
  type VisiblePanelEntry
} from './boardGeometry';

/** A part as it is carried: everything except the cell it will land on. */
export type Lifted = Omit<Part, 'cell'>;

/** A kit's or selection's parts and owned panels carried together as one block. */
export type CarriedBlock = {
  parts: Part[];
  panels: Panel[];
  floating?: Panel['floating'];
};

/** A lifted single part, kit block, or multi-part selection drag. */
export type PartDrag = Lifted & {
  type: 'part';
  pointer: number;
  point: Point;
  base: Board;
  /** Where the press began, to tell a tap from a drag. */
  start: Point;
  /** Where the pointer holds the part, from its top-left corner. */
  grab: Point;
  /** The pointer position whose drop the board shows; lags `point` while a drop would push parts aside. */
  settled: Point;
  /** Where each panel had its cell (0, 0) as the drag began; panels stay still there while parts come and go. */
  pinned: ReadonlyMap<string, Point>;
  /** The panel this part came from, if lifted off the board. */
  sourcePanel?: string;
  /** Target panel unlocked after dwelling `joinDelay` over a foreign panel. */
  joinedTarget?: string;
  /** Target panel highlighted while waiting on `joinDelay`. */
  hoverTarget?: string;
  /** The id a new panel gets if the part lands on the bare drawing. */
  newPanel: string;
  /** Whether it came out of the catalog, spawn menu, or external studio lift rather than off the board. */
  fromBox: boolean;
  /** The board as the drag began. */
  before: Board;
  /** A kit's parts and owned panels, carried as one block of `span`. */
  block?: CarriedBlock;
  /** Where the spawn menu it came from was opened, where a tap puts it. */
  spawnAt?: Point;
  /** For a selection carried from the board, the selected part the press was on, if any. */
  pressed?: string;
  /** Whether the pointer moved at least `tapDistance` off `start`. */
  carried: boolean;
};

/** A corner-handle resize drag on a single selected part. */
export type ResizeDrag = {
  type: 'resize';
  pointer: number;
  point: Point;
  base: Board;
  panel: string;
  id: string;
  span: Span;
  start: Point;
  pinned: ReadonlyMap<string, Point>;
};

/** A selection band dragged across the bare drawing; `start` and `point` are in view pixels. */
export type SelectDrag = {
  type: 'select';
  pointer: number;
  point: Point;
  start: Point;
  base: Board;
};

/** A panel move drag (free plate, floating panel, single-part plate, whole-panel selection, or owned swatch panel). */
export type PanelDrag = {
  type: 'panel';
  pointer: number;
  point: Point;
  base: Board;
  panel: string;
  grab: Point;
  /** Where the press began, to tell a tap on free studs or a single part from a move. */
  start: Point;
  /** Where each panel had its cell (0, 0) as the drag began. */
  pinned: ReadonlyMap<string, Point>;
  /** Whether the pointer moved at least `tapDistance` off `start`. */
  carried: boolean;
  /** The part that received the press when dragging a single-part or whole-panel selection. */
  tappedPartId?: string;
  /** Screen edge previewed for docking while dragging near a border. */
  dockPreview?: DockSide;
  /** Target panel highlighted while waiting on `joinDelay`. */
  hoverTarget?: string;
  /** Settled merged board once `joinDelay` elapsed over a target panel. */
  joined?: { targetId: string; board: Board };
  /** For a swatch's panel: where its swatch's top-left cell starts on the board. */
  owned?: { anchor: Point };
};

/** Any active board drag, owned by the pointer that started it. */
export type Drag = PartDrag | ResizeDrag | SelectDrag | PanelDrag;

/** A dwell or reorder wait armed while dragging over another panel or occupied cells. */
export type PendingDwell = {
  kind: 'panel-join' | 'part-join' | 'part-reorder';
  pointer: number;
  key: string;
  origin: Point;
  targetId: string | undefined;
  delayMs: number;
};

/** A stationary press waiting for `longPressDelay` to open the spawn menu. */
export type LongPressState = {
  pointer: number;
  start: Point;
};

/** An open spawn menu anchored at `at`, plus the pointer id while a long press is still held. */
export type SpawnState = {
  at: Point;
  held?: number;
};

/** An active drag of the floating Edit bar by its grip. */
export type EditBarDrag = {
  pointer: number;
  start: Point;
  origin: Point;
};

/** Complete pure interaction state for `BoardView`. */
export type BoardInteractionState = {
  drag: Drag | undefined;
  pending: PendingDwell | undefined;
  press: LongPressState | undefined;
  selected: ReadonlySet<string>;
  spawn: SpawnState | undefined;
  editBarPos: Point | undefined;
  editBarDrag: EditBarDrag | undefined;
};

/** Part metadata hooks needed by the pure interaction transitions without coupling to the UI registry. */
export type PartPolicy = {
  stretch?: StretchResolver;
  defaultSpan?: (kind: string) => Span;
  ownedDefaults?: (kind: string) => { parts: Kit['parts'] } | undefined;
};

/** Pure geometry and board environment snapshot supplied to each state transition. */
export type BoardInteractionContext = {
  board: Board;
  editing: boolean;
  catalogOpen: boolean;
  openPanel: string | undefined;
  view: BoardViewMetrics;
  pitch: number;
  cell: number;
  discardRect: Rect | undefined;
  safeArea: Rect;
  editBarSize: { width: number; height: number };
  minimumSpan: (room: { width: number; height: number }) => Span;
  policy?: PartPolicy;
  createId?: (prefix: string) => string;
};

/** All inputs accepted by `reduceBoardInteraction`. */
export type BoardInteractionEvent =
  | {
      type: 'start-part-drag';
      pointer: number;
      point: Point;
      part: Lifted;
      elementRect: Rect;
      fromBox?: boolean;
      block?: CarriedBlock;
      spawnAt?: Point;
      grab?: Point;
      base?: Board;
      pressed?: string;
    }
  | {
      type: 'start-new-part';
      pointer: number;
      point: Point;
      kind: string;
      span?: Span;
      elementRect: Rect;
      spawnAt?: Point;
    }
  | {
      type: 'start-kit-drag';
      pointer: number;
      point: Point;
      kit: Kit;
      elementRect: Rect;
      spawnAt?: Point;
    }
  | { type: 'start-resize'; pointer: number; point: Point; panel: string; id: string; span: Span }
  | { type: 'start-owned-drag'; pointer: number; point: Point; panel: Panel; origin: Point }
  | { type: 'start-panel-drag'; pointer: number; point: Point; panel: Panel; origin: Point; tappedPartId?: string }
  | {
      type: 'press-part';
      pointer: number;
      point: Point;
      panel: Panel;
      part: Part;
      origin: Point;
      elementRect: Rect;
    }
  | {
      type: 'press-panel-rim';
      pointer: number;
      button: number;
      point: Point;
      panel: Panel;
      origin: Point;
    }
  | { type: 'press-board'; pointer: number; button: number; point: Point }
  | { type: 'start-selection-drag'; pointer: number; point: Point; pressed?: string }
  | { type: 'arm-long-press'; pointer: number; button: number; point: Point }
  | { type: 'open-spawn-menu'; point: Point }
  | { type: 'close-spawn-menu' }
  | { type: 'start-edit-bar-drag'; pointer: number; button: number; point: Point }
  | { type: 'enter-edit'; storedEditBar?: Point }
  | { type: 'exit-edit' }
  | { type: 'pointer-move'; pointer: number; point: Point }
  | { type: 'pointer-up'; pointer: number; point: Point }
  | { type: 'pointer-cancel'; pointer: number }
  | { type: 'dwell-timeout'; key: string }
  | { type: 'long-press-timeout'; pointer: number }
  | { type: 'escape' }
  | { type: 'workspace-switch' }
  | { type: 'toggle-select'; partId: string }
  | { type: 'set-selected'; ids: ReadonlySet<string> }
  | { type: 'toggle-dock'; panelId: string };

/** Side effects returned by `reduceBoardInteraction` for the host layer to execute. */
export type BoardInteractionEffect =
  | { type: 'commit-board'; board: Board }
  | { type: 'open-panel'; owner: string | undefined }
  | { type: 'toggle-panel'; partId: string }
  | { type: 'close-catalog' }
  | { type: 'save-edit-bar-pos'; fraction: Point }
  | { type: 'schedule-dwell'; key: string; delayMs: number }
  | { type: 'cancel-dwell' }
  | { type: 'schedule-long-press'; pointer: number; delayMs: number }
  | { type: 'cancel-long-press' };

/** Outcome of one pure state-machine step. */
export type BoardInteractionResult = {
  state: BoardInteractionState;
  effects: BoardInteractionEffect[];
  /** Whether the transition consumed the event (e.g. Escape cancelled a drag, or a drag started). */
  handled: boolean;
};

/** Subset of `BoardInteractionContext` needed to evaluate the preview board during a drag. */
export type ShownBoardContext = Pick<
  BoardInteractionContext,
  'editing' | 'catalogOpen' | 'openPanel' | 'view' | 'pitch' | 'discardRect' | 'policy'
>;

/** Returns an idle initial interaction state. */
export function createInitialInteractionState(): BoardInteractionState {
  return {
    drag: undefined,
    pending: undefined,
    press: undefined,
    selected: new Set<string>(),
    spawn: undefined,
    editBarPos: undefined,
    editBarDrag: undefined
  };
}

/**
 * Pure reducer for all board pointer, keyboard, timer, and workspace-switch interactions.
 * Performs no DOM reads or timer scheduling; returns the next state and explicit side effects.
 */
export function reduceBoardInteraction(
  state: BoardInteractionState,
  event: BoardInteractionEvent,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  switch (event.type) {
    case 'start-part-drag':
      return startPartDragTransition(state, event, ctx);

    case 'start-new-part': {
      const span = event.span ?? ctx.policy?.defaultSpan?.(event.kind) ?? { columns: 1, rows: 1 };
      const createId = ctx.createId ?? newId;
      if (event.kind === 'floating') {
        return startPartDragTransition(
          state,
          {
            type: 'start-part-drag',
            pointer: event.pointer,
            point: event.point,
            part: { id: createId('panel'), kind: 'kit', span },
            elementRect: event.elementRect,
            fromBox: true,
            spawnAt: event.spawnAt,
            block: { parts: [], panels: [], floating: true }
          },
          ctx
        );
      }

      return startPartDragTransition(
        state,
        {
          type: 'start-part-drag',
          pointer: event.pointer,
          point: event.point,
          part: { id: createId('part'), kind: event.kind, span },
          elementRect: event.elementRect,
          fromBox: true,
          spawnAt: event.spawnAt
        },
        ctx
      );
    }

    case 'start-kit-drag': {
      const block = unpackKit(event.kit);
      const bounds = partsBounds(block.parts);
      const createId = ctx.createId ?? newId;
      return startPartDragTransition(
        state,
        {
          type: 'start-part-drag',
          pointer: event.pointer,
          point: event.point,
          part: { id: createId('block'), kind: 'kit', span: { columns: bounds.columns, rows: bounds.rows } },
          elementRect: event.elementRect,
          fromBox: true,
          block,
          spawnAt: event.spawnAt
        },
        ctx
      );
    }

    case 'start-resize':
      return startResizeTransition(state, event, ctx);

    case 'start-owned-drag':
      return startOwnedDragTransition(state, event, ctx);

    case 'start-panel-drag':
      return startPanelDragTransition(state, event, ctx);

    case 'press-part':
      return pressPartTransition(state, event, ctx);

    case 'press-panel-rim':
      return pressPanelRimTransition(state, event, ctx);

    case 'press-board':
      return pressBoardTransition(state, event, ctx);

    case 'start-selection-drag':
      return startSelectionDragTransition(state, event, ctx);

    case 'arm-long-press':
      return armLongPressTransition(state, event);

    case 'open-spawn-menu':
      return openSpawnMenuTransition(state, event);

    case 'close-spawn-menu':
      return { state: { ...state, spawn: undefined }, effects: [], handled: state.spawn !== undefined };

    case 'start-edit-bar-drag':
      return startEditBarDragTransition(state, event);

    case 'enter-edit': {
      const pos = computeInitialEditBarSpot(
        ctx.pitch,
        ctx.board,
        ctx.view,
        ctx.editBarSize,
        event.storedEditBar,
        ctx.minimumSpan,
        ctx.policy?.stretch
      );
      return {
        state: {
          ...state,
          selected: new Set<string>(),
          spawn: undefined,
          editBarPos: pos,
          editBarDrag: undefined
        },
        effects: [],
        handled: true
      };
    }

    case 'exit-edit': {
      const effects: BoardInteractionEffect[] = [];
      if (state.press) {
        effects.push({ type: 'cancel-long-press' });
      }

      return {
        state: {
          ...state,
          press: undefined,
          selected: new Set<string>(),
          spawn: undefined,
          editBarPos: undefined,
          editBarDrag: undefined
        },
        effects,
        handled: true
      };
    }

    case 'pointer-move':
      return pointerMoveTransition(state, event, ctx);

    case 'pointer-up':
      return pointerUpTransition(state, event, ctx);

    case 'pointer-cancel':
      return pointerCancelTransition(state, event, ctx);

    case 'dwell-timeout':
      return dwellTimeoutTransition(state, event, ctx);

    case 'long-press-timeout':
      return longPressTimeoutTransition(state, event);

    case 'escape':
      return escapeTransition(state);

    case 'workspace-switch':
      return workspaceSwitchTransition(state);

    case 'toggle-select': {
      const next = new Set(state.selected);
      if (next.has(event.partId)) {
        next.delete(event.partId);
      } else {
        next.add(event.partId);
      }

      return { state: { ...state, selected: next }, effects: [], handled: true };
    }

    case 'set-selected':
      return { state: { ...state, selected: event.ids }, effects: [], handled: true };

    case 'toggle-dock': {
      const panel = ctx.board.panels.find((candidate) => candidate.id === event.panelId);
      if (!panel) {
        return { state, effects: [], handled: false };
      }

      const entries = computeVisible(ctx.board, state.drag, ctx);
      const next = toggleDockPanelBoard(ctx.board, panel, entries, ctx.view, ctx.pitch, ctx.policy?.stretch);
      if (!next) {
        return { state, effects: [], handled: false };
      }

      return { state, effects: [{ type: 'commit-board', board: next }], handled: true };
    }
  }
}

/** Computes the board currently previewed on screen, incorporating any active drag state. */
export function shownBoard(board: Board, drag: Drag | undefined, ctx: ShownBoardContext): Board {
  if (!drag) {
    return board;
  }

  if (drag.type === 'part' && !drag.carried) {
    return drag.before;
  }

  if (drag.type === 'select') {
    return board;
  }

  if (drag.type === 'part') {
    return evaluatePartDrop(drag, drag.settled, drag.joinedTarget !== undefined, ctx).board;
  }

  if (drag.type === 'panel' && drag.joined) {
    return drag.joined.board;
  }

  return panelDragResult(drag, ctx);
}

/** The panel origins kept stationary during `drag`, if any. */
export function pinnedOrigins(drag: Drag | undefined): ReadonlyMap<string, Point> | undefined {
  return drag?.type === 'part' || drag?.type === 'resize' ? drag.pinned : undefined;
}

/**
 * Whether `point` on the page is over the top discard capsule: while editing, while the catalog is open, and while a
 * new part is carried from anywhere, so that an external studio lift can always be cancelled.
 */
export function isOverDiscard(
  point: Point,
  drag: Drag | undefined,
  editing: boolean,
  catalogOpen: boolean,
  discardRect: Rect | undefined
): boolean {
  if (!editing && !catalogOpen && !(drag?.type === 'part' && drag.fromBox)) {
    return false;
  }

  return insideRect(point, discardRect);
}

/** Whether part `id` is currently carried (alone or inside a block) and renders only as its landing slot. */
export function isPartCarried(drag: Drag | undefined, id: string): boolean {
  if (drag?.type !== 'part' || !drag.carried) {
    return false;
  }

  return drag.id === id || drag.block?.parts.some((inBlock) => inBlock.id === id) === true;
}

/**
 * Newline-joined ids of carried parts so reactive consumers only rerun when a carry begins or ends, never on every
 * pointer move.
 */
export function carriedPartIds(drag: Drag | undefined): string {
  if (drag?.type !== 'part' || !drag.carried) {
    return '';
  }

  return [drag.id, ...(drag.block?.parts.map((part) => part.id) ?? [])].join('\n');
}

/** Panel id highlighted as an intentional merge target while waiting on `joinDelay`. */
export function joinHoverTarget(drag: Drag | undefined): string | undefined {
  if (drag?.type === 'part' || drag?.type === 'panel') {
    return drag.hoverTarget;
  }

  return undefined;
}

/** The band rectangle being dragged across the board in view pixels, or `undefined`. */
export function activeBandRect(drag: Drag | undefined): Rect | undefined {
  return drag?.type === 'select' ? bandRect(drag.start, drag.point) : undefined;
}

/** The committed selection, or the parts touched by the active selection band while dragging. */
export function activeSelection(
  selected: ReadonlySet<string>,
  drag: Drag | undefined,
  entries: readonly VisiblePanelEntry[],
  pitch: number
): ReadonlySet<string> {
  const dragged = activeBandRect(drag);
  if (!dragged) {
    return selected;
  }

  return new Set(
    entries.flatMap(({ panel, frame }) =>
      panel.parts
        .filter((part) => overlap(dragged, partRect(pitch, part, frame.origin)) > 0)
        .map((part) => part.id)
    )
  );
}

/** The board a resize or panel drag would produce if ended right now. */
export function panelDragResult(
  drag: ResizeDrag | PanelDrag,
  ctx: Pick<BoardInteractionContext, 'view' | 'pitch' | 'policy'>
): Board {
  const stretch = ctx.policy?.stretch;
  if (drag.type === 'resize') {
    const panel = drag.base.panels.find((candidate) => candidate.id === drag.panel);
    if (!panel) {
      return drag.base;
    }

    const span = spanAfter(ctx.pitch, drag.span, {
      x: drag.point.x - drag.start.x,
      y: drag.point.y - drag.start.y
    });
    const part = panel.parts.find((candidate) => candidate.id === drag.id);
    if (panel.dock && part && stretch?.(part.kind) === 'rows') {
      // A docked part's rows follow the view. Dragging its corner up takes the panel off the edge at the dragged
      // size, where it stood; otherwise only its columns change and the stored rows wait for an undock.
      if (span.rows >= drag.span.rows) {
        const columns = { columns: span.columns, rows: part.span.rows };
        return replacePanel(drag.base, panel.id, { ...panel, parts: resizePart(panel.parts, drag.id, columns) });
      }

      return replacePanel(drag.base, panel.id, {
        ...panel,
        dock: undefined,
        parts: resizePart(panel.parts, drag.id, span)
      });
    }

    return replacePanel(drag.base, panel.id, { ...panel, parts: resizePart(panel.parts, drag.id, span) });
  }

  const panel = drag.base.panels.find((candidate) => candidate.id === drag.panel);
  if (!panel) {
    return drag.base;
  }

  if (drag.owned) {
    const pointer = toViewPoint(drag.point, ctx.view);
    const offset = {
      column: Math.round((pointer.x - drag.grab.x - drag.owned.anchor.x) / ctx.pitch),
      row: Math.round((pointer.y - drag.grab.y - drag.owned.anchor.y) / ctx.pitch)
    };
    return replacePanel(drag.base, panel.id, { ...panel, offset });
  }

  const pointer = toViewPoint(drag.point, ctx.view);
  const undocked = dockedLayout(ctx.pitch, { ...panel, dock: undefined }, ctx.view, stretch);
  const offset = frameAt(ctx.pitch, undocked, { x: 0, y: 0 }).rect;
  const at = {
    x: (pointer.x - drag.grab.x + (panel.floating ? offset.left : 0)) / ctx.view.width,
    y: (pointer.y - drag.grab.y + (panel.floating ? offset.top : 0)) / ctx.view.height
  };
  const nextDock = drag.dockPreview;
  return replacePanel(drag.base, panel.id, {
    ...panel,
    at: nextDock ? panel.at : at,
    dock: nextDock
  });
}

/**
 * Evaluates where a lifted part or block held at `point` would land: the resulting board, whether it lands on the
 * `board` or `discard`, a spot `key`, target panel id, and whether it `pushes` or `expands` an existing panel.
 */
export function evaluatePartDrop(
  drag: PartDrag,
  point: Point,
  allowJoin: boolean,
  ctx: ShownBoardContext
) {
  const stretch = ctx.policy?.stretch;
  const { view, pitch } = ctx;
  const carried = new Set(drag.block ? drag.block.parts.map((part) => part.id) : [drag.id]);
  const ancestry = { panels: [...drag.before.panels, ...(drag.block?.panels ?? [])] };
  const accepts = (panel: Panel) => canDropParts(ancestry, panel, carried);
  const part = { id: drag.id, kind: drag.kind, span: drag.span, looks: drag.looks, [partData]: drag[partData] };
  const withOwned = (board: Board, anchor: Rect): Board =>
    drag.block
      ? {
          ...board,
          panels: [
            ...board.panels,
            ...drag.block.panels.map((panel) => {
              if (panel.owner) {
                return panel;
              }

              const { rect } = ownedFrame(pitch, panel, anchor, view, safeArea(pitch, board, view, true, stretch));
              return { ...panel, at: { x: rect.left / view.width, y: rect.top / view.height } };
            })
          ]
        }
      : board;

  const placeOn = (panel: Panel, wanted: Cell) => {
    const prevBounds = panel.parts.length > 0 ? partsBounds(panel.parts) : undefined;
    const blockBounds = drag.block ? partsBounds(drag.block.parts) : undefined;
    const room = panel.dock
      ? dockedRoom(panel.parts, wanted, blockBounds ?? drag.span, stretch)
      : { parts: panel.parts, cell: wanted };
    const cell = room.cell;
    const placed = drag.block
      ? placeBlock(room.parts, drag.block.parts, cell)
      : placePart(room.parts, { ...part, cell });
    const nextBounds = partsBounds(placed);
    const expands =
      prevBounds !== undefined &&
      (nextBounds.column < prevBounds.column ||
        nextBounds.row < prevBounds.row ||
        nextBounds.column + nextBounds.columns > prevBounds.column + prevBounds.columns ||
        nextBounds.row + nextBounds.rows > prevBounds.row + prevBounds.rows);
    const before = new Map(panel.parts.map((other) => [other.id, other.cell]));
    const host = { ...panel, parts: placed };
    const origin = drag.pinned.get(panel.id) ?? panelFrame(pitch, host, view, true, undefined, stretch).origin;
    const anchor = {
      left: origin.x + cell.column * pitch,
      top: origin.y + cell.row * pitch,
      width: drag.span.columns * pitch - cellGap,
      height: drag.span.rows * pitch - cellGap
    };
    return {
      board: withOwned(putPanel(drag.base, host), anchor),
      key: `${panel.id}:${cell.column},${cell.row}`,
      targetId: panel.id,
      pushes: placed.some((other) => before.has(other.id) && before.get(other.id) !== other.cell),
      expands
    };
  };

  if (isOverDiscard(point, drag, ctx.editing, ctx.catalogOpen, ctx.discardRect)) {
    return {
      where: 'discard' as const,
      board: drag.base,
      key: 'discard',
      targetId: undefined,
      pushes: false,
      expands: false
    };
  }

  const pointer = toViewPoint(point, view);
  const corner = { x: pointer.x - drag.grab.x, y: pointer.y - drag.grab.y };
  const target = drag.block?.floating
    ? undefined
    : pointerTarget(
        visiblePanels(pitch, drag.base, ctx.openPanel, ctx.editing, view, drag.pinned, stretch).filter((entry) =>
          accepts(entry.panel)
        ),
        pointer,
        pitch
      );
  if (target && allowJoin) {
    return {
      where: 'board' as const,
      ...placeOn(target.panel, nearestCell(pitch, target.frame.origin, corner))
    };
  }

  const placedAt = { x: corner.x / view.width, y: corner.y / view.height };
  const parts = drag.block ? drag.block.parts : [{ ...part, cell: { column: 0, row: 0 } }];
  return {
    where: 'board' as const,
    board: withOwned(
      {
        ...drag.base,
        panels: [...drag.base.panels, { id: drag.newPanel, at: placedAt, parts, floating: drag.block?.floating }]
      },
      panelFrame(
        pitch,
        { id: drag.newPanel, at: placedAt, parts, floating: drag.block?.floating },
        view,
        true,
        undefined,
        stretch
      ).rect
    ),
    key: 'new',
    targetId: target?.panel.id,
    pushes: false,
    expands: false
  };
}

/** Finds another panel under `pointer` (within its `0.5 * pitch` halo) that can accept `panel`'s parts. */
export function findPanelJoinTarget(
  drag: PanelDrag,
  panel: Panel,
  pointer: Point,
  ctx: Pick<BoardInteractionContext, 'openPanel' | 'editing' | 'view' | 'pitch' | 'policy'>
): VisiblePanelEntry | undefined {
  const carried = new Set(panel.parts.map((part) => part.id));
  const entries = visiblePanels(
    ctx.pitch,
    drag.base,
    ctx.openPanel,
    ctx.editing,
    ctx.view,
    drag.pinned,
    ctx.policy?.stretch
  ).filter((entry) => entry.panel.id !== panel.id && canDropParts(drag.base, entry.panel, carried));
  return pointerTarget(entries, pointer, ctx.pitch);
}

/** Merges `panel`'s parts as one normalized block into `target` at `pointer` and removes the source panel. */
export function mergePanelIntoTarget(
  drag: PanelDrag,
  panel: Panel,
  target: VisiblePanelEntry,
  pointer: Point,
  pitch: number,
  stretch?: StretchResolver
): Board {
  const corner = { x: pointer.x - drag.grab.x, y: pointer.y - drag.grab.y };
  const cell = nearestCell(pitch, target.frame.origin, corner);
  const withoutSource: Board = {
    ...drag.base,
    panels: drag.base.panels.filter((candidate) => candidate.id !== panel.id)
  };
  const block = fromOrigin(panel.parts);
  const room = target.panel.dock
    ? dockedRoom(target.panel.parts, cell, partsBounds(block), stretch)
    : { parts: target.panel.parts, cell };
  return putPanel(withoutSource, { ...target.panel, parts: placeBlock(room.parts, block, room.cell) });
}

function mayStartDrag(
  state: BoardInteractionState,
  pointer: number
): { allowed: false } | { allowed: true; state: BoardInteractionState; effects: BoardInteractionEffect[] } {
  if (state.drag && state.drag.pointer !== pointer) {
    return { allowed: false };
  }

  if (state.pending) {
    return {
      allowed: true,
      state: { ...state, pending: undefined },
      effects: [{ type: 'cancel-dwell' }]
    };
  }

  return { allowed: true, state, effects: [] };
}

function computeOrigins(board: Board, ctx: BoardInteractionContext): ReadonlyMap<string, Point> {
  const frames = visiblePanels(
    ctx.pitch,
    board,
    ctx.openPanel,
    ctx.editing,
    ctx.view,
    undefined,
    ctx.policy?.stretch
  );
  return new Map(frames.map(({ panel, frame }) => [panel.id, frame.origin]));
}

function computeVisible(board: Board, drag: Drag | undefined, ctx: BoardInteractionContext): VisiblePanelEntry[] {
  return visiblePanels(
    ctx.pitch,
    shownBoard(board, drag, ctx),
    ctx.openPanel,
    ctx.editing,
    ctx.view,
    pinnedOrigins(drag),
    ctx.policy?.stretch
  );
}

function startPartDragTransition(
  state: BoardInteractionState,
  event: Extract<BoardInteractionEvent, { type: 'start-part-drag' }>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const gate = mayStartDrag(state, event.pointer);
  if (!gate.allowed) {
    return { state, effects: [], handled: false };
  }

  const createId = ctx.createId ?? newId;
  const fromBox = event.fromBox ?? false;
  const grab = computeGrabOffset(
    event.point,
    event.elementRect,
    event.part.span,
    ctx.cell,
    ctx.pitch,
    fromBox,
    event.block !== undefined || event.spawnAt !== undefined,
    event.grab
  );
  const existing = findPart(ctx.board, event.part.id);
  const drag: PartDrag = {
    type: 'part',
    pointer: event.pointer,
    point: event.point,
    start: event.point,
    grab,
    settled: event.point,
    base: event.base ?? (existing ? removePart(ctx.board, event.part.id) : ctx.board),
    before: ctx.board,
    pinned: computeOrigins(ctx.board, ctx),
    sourcePanel: existing?.panel.id,
    newPanel: createId('panel'),
    fromBox,
    block: event.block,
    spawnAt: event.spawnAt,
    pressed: event.pressed,
    carried: false,
    ...event.part
  };
  return { state: { ...gate.state, drag }, effects: gate.effects, handled: true };
}

function startResizeTransition(
  state: BoardInteractionState,
  event: Extract<BoardInteractionEvent, { type: 'start-resize' }>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const gate = mayStartDrag(state, event.pointer);
  if (!gate.allowed) {
    return { state, effects: [], handled: false };
  }

  const drag: ResizeDrag = {
    type: 'resize',
    pointer: event.pointer,
    point: event.point,
    start: event.point,
    base: ctx.board,
    pinned: computeOrigins(ctx.board, ctx),
    panel: event.panel,
    id: event.id,
    span: event.span
  };
  return { state: { ...gate.state, drag }, effects: gate.effects, handled: true };
}

function startOwnedDragTransition(
  state: BoardInteractionState,
  event: Extract<BoardInteractionEvent, { type: 'start-owned-drag' }>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const gate = mayStartDrag(state, event.pointer);
  if (!gate.allowed) {
    return { state, effects: [], handled: false };
  }

  const visible = computeVisible(ctx.board, gate.state.drag, ctx);
  const host = visible.find((entry) => entry.panel.parts.some((part) => part.id === event.panel.owner));
  const anchor = host?.panel.parts.find((part) => part.id === event.panel.owner);
  if (event.panel.parts.length === 0 || !host || !anchor) {
    return { state: gate.state, effects: gate.effects, handled: false };
  }

  const pressed = toViewPoint(event.point, ctx.view);
  const drag: PanelDrag = {
    type: 'panel',
    pointer: event.pointer,
    point: event.point,
    grab: { x: pressed.x - event.origin.x, y: pressed.y - event.origin.y },
    base: ctx.board,
    pinned: computeOrigins(ctx.board, ctx),
    panel: event.panel.id,
    start: event.point,
    carried: false,
    owned: {
      anchor: {
        x: host.frame.origin.x + anchor.cell.column * ctx.pitch,
        y: host.frame.origin.y + anchor.cell.row * ctx.pitch
      }
    }
  };
  return { state: { ...gate.state, drag }, effects: gate.effects, handled: true };
}

function startPanelDragTransition(
  state: BoardInteractionState,
  event: Extract<BoardInteractionEvent, { type: 'start-panel-drag' }>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const gate = mayStartDrag(state, event.pointer);
  if (!gate.allowed) {
    return { state, effects: [], handled: false };
  }

  const pressed = toViewPoint(event.point, ctx.view);
  const drag: PanelDrag = {
    type: 'panel',
    pointer: event.pointer,
    point: event.point,
    grab: { x: pressed.x - event.origin.x, y: pressed.y - event.origin.y },
    base: ctx.board,
    pinned: computeOrigins(ctx.board, ctx),
    panel: event.panel.id,
    start: event.point,
    carried: false,
    tappedPartId: event.tappedPartId,
    dockPreview: event.panel.dock
  };
  return { state: { ...gate.state, drag }, effects: gate.effects, handled: true };
}

function pressPartTransition(
  state: BoardInteractionState,
  event: Extract<BoardInteractionEvent, { type: 'press-part' }>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  if (!ctx.editing) {
    return { state, effects: [], handled: false };
  }

  const visible = computeVisible(ctx.board, state.drag, ctx);
  const currentSelection = activeSelection(state.selected, state.drag, visible, ctx.pitch);
  if (currentSelection.has(event.part.id)) {
    const whole = selectedWholePanel(ctx.board, currentSelection);
    if (whole && whole.id === event.panel.id) {
      return startPanelDragTransition(
        state,
        {
          type: 'start-panel-drag',
          pointer: event.pointer,
          point: event.point,
          panel: event.panel,
          origin: event.origin,
          tappedPartId: event.part.id
        },
        ctx
      );
    }

    return startSelectionDragTransition(
      state,
      { type: 'start-selection-drag', pointer: event.pointer, point: event.point, pressed: event.part.id },
      ctx
    );
  }

  if (event.panel.parts.length === 1 && event.panel.owner === undefined) {
    return startPanelDragTransition(
      state,
      {
        type: 'start-panel-drag',
        pointer: event.pointer,
        point: event.point,
        panel: event.panel,
        origin: event.origin,
        tappedPartId: event.part.id
      },
      ctx
    );
  }

  return startPartDragTransition(
    state,
    {
      type: 'start-part-drag',
      pointer: event.pointer,
      point: event.point,
      part: event.part,
      elementRect: event.elementRect
    },
    ctx
  );
}

function pressPanelRimTransition(
  state: BoardInteractionState,
  event: Extract<BoardInteractionEvent, { type: 'press-panel-rim' }>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  if (!ctx.editing) {
    return { state, effects: [], handled: false };
  }

  const first =
    event.panel.owner === undefined
      ? startPanelDragTransition(
          state,
          {
            type: 'start-panel-drag',
            pointer: event.pointer,
            point: event.point,
            panel: event.panel,
            origin: event.origin
          },
          ctx
        )
      : startOwnedDragTransition(
          state,
          {
            type: 'start-owned-drag',
            pointer: event.pointer,
            point: event.point,
            panel: event.panel,
            origin: event.origin
          },
          ctx
        );
  const armed = armLongPressTransition(first.state, {
    type: 'arm-long-press',
    pointer: event.pointer,
    button: event.button,
    point: event.point
  });
  return {
    state: armed.state,
    effects: [...first.effects, ...armed.effects],
    handled: first.handled
  };
}

function pressBoardTransition(
  state: BoardInteractionState,
  event: Extract<BoardInteractionEvent, { type: 'press-board' }>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const gate = mayStartDrag(state, event.pointer);
  let dragResult: BoardInteractionResult;
  if (!gate.allowed) {
    dragResult = { state, effects: [], handled: false };
  } else {
    const at = toViewPoint(event.point, ctx.view);
    const visible = computeVisible(ctx.board, gate.state.drag, ctx);
    const currentSelection = activeSelection(gate.state.selected, gate.state.drag, visible, ctx.pitch);
    const isLifted = gate.state.drag?.type === 'part';
    const rect = isLifted ? undefined : selectionRect(visible, currentSelection, ctx.pitch);
    if (rect && overlap({ left: at.x, top: at.y, width: 1, height: 1 }, rect) > 0) {
      const whole = selectedWholePanel(ctx.board, currentSelection);
      const entry = whole ? visible.find((candidate) => candidate.panel.id === whole.id) : undefined;
      if (whole && entry) {
        dragResult = startPanelDragTransition(
          gate.state,
          {
            type: 'start-panel-drag',
            pointer: event.pointer,
            point: event.point,
            panel: whole,
            origin: entry.frame.origin
          },
          ctx
        );
      } else {
        dragResult = startSelectionDragTransition(
          gate.state,
          { type: 'start-selection-drag', pointer: event.pointer, point: event.point },
          ctx
        );
      }
      dragResult = {
        ...dragResult,
        effects: [...gate.effects, ...dragResult.effects]
      };
    } else {
      const drag: SelectDrag = {
        type: 'select',
        pointer: event.pointer,
        point: at,
        start: at,
        base: ctx.board
      };
      dragResult = {
        state: { ...gate.state, drag },
        effects: gate.effects,
        handled: true
      };
    }
  }

  const armed = armLongPressTransition(dragResult.state, {
    type: 'arm-long-press',
    pointer: event.pointer,
    button: event.button,
    point: event.point
  });
  return {
    state: armed.state,
    effects: [...dragResult.effects, ...armed.effects],
    handled: dragResult.handled
  };
}

function startSelectionDragTransition(
  state: BoardInteractionState,
  event: Extract<BoardInteractionEvent, { type: 'start-selection-drag' }>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const visible = computeVisible(ctx.board, state.drag, ctx);
  const block = selectionBlock(visible, state.selected, ctx.pitch);
  if (!block) {
    return { state, effects: [], handled: false };
  }

  const createId = ctx.createId ?? newId;
  const pressedAt = toViewPoint(event.point, ctx.view);
  return startPartDragTransition(
    state,
    {
      type: 'start-part-drag',
      pointer: event.pointer,
      point: event.point,
      part: { id: createId('block'), kind: 'kit', span: block.span },
      elementRect: { left: 0, top: 0, width: 0, height: 0 },
      block: { parts: block.parts, panels: [] },
      grab: { x: pressedAt.x - block.origin.x, y: pressedAt.y - block.origin.y },
      base: block.ids.reduce((next, id) => removePart(next, id), ctx.board),
      pressed: event.pressed
    },
    ctx
  );
}

function armLongPressTransition(
  state: BoardInteractionState,
  event: Extract<BoardInteractionEvent, { type: 'arm-long-press' }>
): BoardInteractionResult {
  if (event.button !== 0) {
    return { state, effects: [], handled: false };
  }

  const effects: BoardInteractionEffect[] = [];
  if (state.press) {
    effects.push({ type: 'cancel-long-press' });
  }

  effects.push({ type: 'schedule-long-press', pointer: event.pointer, delayMs: longPressDelay });
  return {
    state: { ...state, press: { pointer: event.pointer, start: event.point } },
    effects,
    handled: true
  };
}

function openSpawnMenuTransition(
  state: BoardInteractionState,
  event: Extract<BoardInteractionEvent, { type: 'open-spawn-menu' }>
): BoardInteractionResult {
  if (state.spawn) {
    return { state, effects: [], handled: true };
  }

  const effects: BoardInteractionEffect[] = [];
  const held = state.press?.pointer;
  if (state.press) {
    effects.push({ type: 'cancel-long-press' });
  }

  let drag = state.drag;
  let pending = state.pending;
  if (held !== undefined && drag?.pointer === held) {
    if (pending) {
      effects.push({ type: 'cancel-dwell' });
      pending = undefined;
    }

    drag = undefined;
  }

  return {
    state: { ...state, press: undefined, drag, pending, spawn: { at: event.point, held } },
    effects,
    handled: true
  };
}

function startEditBarDragTransition(
  state: BoardInteractionState,
  event: Extract<BoardInteractionEvent, { type: 'start-edit-bar-drag' }>
): BoardInteractionResult {
  if (event.button !== 0 || !state.editBarPos) {
    return { state, effects: [], handled: false };
  }

  return {
    state: {
      ...state,
      editBarDrag: { pointer: event.pointer, start: event.point, origin: state.editBarPos }
    },
    effects: [],
    handled: true
  };
}

function pointerMoveTransition(
  state: BoardInteractionState,
  event: Extract<BoardInteractionEvent, { type: 'pointer-move' }>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const effects: BoardInteractionEffect[] = [];
  let nextState = state;

  if (nextState.press && event.pointer === nextState.press.pointer) {
    if (Math.hypot(event.point.x - nextState.press.start.x, event.point.y - nextState.press.start.y) >= tapDistance) {
      effects.push({ type: 'cancel-long-press' });
      nextState = { ...nextState, press: undefined };
    }
  }

  if (nextState.editBarDrag && event.pointer === nextState.editBarDrag.pointer) {
    const barDrag = nextState.editBarDrag;
    const pos = clampEditBar(
      {
        x: barDrag.origin.x + event.point.x - barDrag.start.x,
        y: barDrag.origin.y + event.point.y - barDrag.start.y
      },
      ctx.editBarSize,
      ctx.safeArea
    );
    return { state: { ...nextState, editBarPos: pos }, effects, handled: true };
  }

  const current = nextState.drag;
  if (!current || event.pointer !== current.pointer) {
    return { state: nextState, effects, handled: effects.length > 0 };
  }

  const point = event.point;
  if (current.type === 'select') {
    return {
      state: { ...nextState, drag: { ...current, point: toViewPoint(point, ctx.view) } },
      effects,
      handled: true
    };
  }

  if (current.type === 'resize') {
    return {
      state: { ...nextState, drag: { ...current, point } },
      effects,
      handled: true
    };
  }

  if (current.type === 'panel') {
    return movePanelDrag(nextState, current, point, effects, ctx);
  }

  return movePartDrag(nextState, current, point, effects, ctx);
}

function movePanelDrag(
  state: BoardInteractionState,
  current: PanelDrag,
  point: Point,
  effects: BoardInteractionEffect[],
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const moved = Math.hypot(point.x - current.start.x, point.y - current.start.y) >= tapDistance;
  const carried = current.carried || moved;
  if (current.owned || !ctx.editing) {
    return { state: { ...state, drag: { ...current, point, carried } }, effects, handled: true };
  }

  const panel = current.base.panels.find((candidate) => candidate.id === current.panel);
  if (!panel) {
    return { state: { ...state, drag: { ...current, point, carried } }, effects, handled: true };
  }

  const cancelDwell = () => {
    if (state.pending) {
      effects.push({ type: 'cancel-dwell' });
    }
  };

  if (isOverDiscard(point, current, ctx.editing, ctx.catalogOpen, ctx.discardRect)) {
    cancelDwell();
    return {
      state: {
        ...state,
        pending: undefined,
        drag: { ...current, point, carried, dockPreview: undefined, hoverTarget: undefined, joined: undefined }
      },
      effects,
      handled: true
    };
  }

  const stretch = ctx.policy?.stretch;
  const pointer = toViewPoint(point, ctx.view);
  const layout = dockedLayout(ctx.pitch, { ...panel, dock: undefined }, ctx.view, stretch);
  const rect = frameAt(ctx.pitch, layout, { x: 0, y: 0 }).rect;
  const panelLeft = pointer.x - current.grab.x + rect.left;
  const panelRight = panelLeft + rect.width;
  const dockPreview = resolveDockPreview(current.dockPreview, panelLeft, panelRight, ctx.view.width, ctx.pitch, (side) =>
    canDock(ctx.pitch, current.base, panel.id, side, ctx.view, stretch)
  );

  // Free panels can intentionally merge into another panel by dwelling `joinDelay` over it. Over a docked panel
  // that wins over docking beside it: the pointer there is at the screen edge, where a dock would preview too.
  const candidateTarget = carried && !panel.floating ? findPanelJoinTarget(current, panel, pointer, ctx) : undefined;
  if (dockPreview && !candidateTarget?.panel.dock) {
    cancelDwell();
    return {
      state: {
        ...state,
        pending: undefined,
        drag: { ...current, point, carried, dockPreview, hoverTarget: undefined, joined: undefined }
      },
      effects,
      handled: true
    };
  }

  if (!candidateTarget) {
    cancelDwell();
    return {
      state: {
        ...state,
        pending: undefined,
        drag: { ...current, point, carried, dockPreview: undefined, hoverTarget: undefined, joined: undefined }
      },
      effects,
      handled: true
    };
  }

  if (current.joined?.targetId === candidateTarget.panel.id) {
    const merged = mergePanelIntoTarget(current, panel, candidateTarget, pointer, ctx.pitch, stretch);
    return {
      state: {
        ...state,
        drag: {
          ...current,
          point,
          carried,
          dockPreview: undefined,
          hoverTarget: candidateTarget.panel.id,
          joined: { targetId: candidateTarget.panel.id, board: merged }
        }
      },
      effects,
      handled: true
    };
  }

  const dwellKey = `panel-join:${candidateTarget.panel.id}`;
  const drifted =
    !state.pending || Math.hypot(point.x - state.pending.origin.x, point.y - state.pending.origin.y) >= ctx.pitch * 0.5;
  let pending = state.pending;
  if (pending?.key !== dwellKey || drifted) {
    cancelDwell();
    pending = {
      kind: 'panel-join',
      pointer: current.pointer,
      key: dwellKey,
      origin: point,
      targetId: candidateTarget.panel.id,
      delayMs: joinDelay
    };
    effects.push({ type: 'schedule-dwell', key: dwellKey, delayMs: joinDelay });
  }

  return {
    state: {
      ...state,
      pending,
      drag: {
        ...current,
        point,
        carried,
        dockPreview: undefined,
        hoverTarget: candidateTarget.panel.id,
        joined: undefined
      }
    },
    effects,
    handled: true
  };
}

function movePartDrag(
  state: BoardInteractionState,
  current: PartDrag,
  point: Point,
  effects: BoardInteractionEffect[],
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const moved = Math.hypot(point.x - current.start.x, point.y - current.start.y) >= tapDistance;
  if (moved && openChain(ctx.board, ctx.openPanel).has(current.id)) {
    effects.push({ type: 'open-panel', owner: findPart(ctx.board, current.id)?.panel.owner });
  }

  const carried = current.carried || moved;
  const drop = evaluatePartDrop(current, point, true, ctx);
  const sameTargetJoined = drop.targetId !== undefined && current.joinedTarget === drop.targetId;
  const needsJoinWait =
    drop.targetId !== undefined &&
    drop.targetId !== current.sourcePanel &&
    (drop.pushes || drop.expands) &&
    !sameTargetJoined;

  const cancelDwell = () => {
    if (state.pending) {
      effects.push({ type: 'cancel-dwell' });
    }
  };

  if (needsJoinWait) {
    const dwellKey = `part-join:${drop.targetId}`;
    const drifted =
      !state.pending ||
      Math.hypot(point.x - state.pending.origin.x, point.y - state.pending.origin.y) >= ctx.pitch * 0.5;
    let pending = state.pending;
    if (pending?.key !== dwellKey || drifted) {
      cancelDwell();
      pending = {
        kind: 'part-join',
        pointer: current.pointer,
        key: dwellKey,
        origin: point,
        targetId: drop.targetId,
        delayMs: joinDelay
      };
      effects.push({ type: 'schedule-dwell', key: dwellKey, delayMs: joinDelay });
    }

    return {
      state: {
        ...state,
        pending,
        drag: {
          ...current,
          point,
          settled: point,
          carried,
          joinedTarget: undefined,
          hoverTarget: drop.targetId
        }
      },
      effects,
      handled: true
    };
  }

  if (!drop.pushes) {
    cancelDwell();
    return {
      state: {
        ...state,
        pending: undefined,
        drag: {
          ...current,
          point,
          settled: point,
          carried,
          joinedTarget: drop.targetId,
          hoverTarget: undefined
        }
      },
      effects,
      handled: true
    };
  }

  let pending = state.pending;
  if (drop.key !== pending?.key) {
    cancelDwell();
    pending = {
      kind: 'part-reorder',
      pointer: current.pointer,
      key: drop.key,
      origin: point,
      targetId: drop.targetId,
      delayMs: reorderDelay
    };
    effects.push({ type: 'schedule-dwell', key: drop.key, delayMs: reorderDelay });
  }

  return {
    state: {
      ...state,
      pending,
      drag: { ...current, point, carried, hoverTarget: undefined }
    },
    effects,
    handled: true
  };
}

function pointerUpTransition(
  state: BoardInteractionState,
  event: Extract<BoardInteractionEvent, { type: 'pointer-up' }>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const effects: BoardInteractionEffect[] = [];
  let nextState = state;

  if (nextState.press && event.pointer === nextState.press.pointer) {
    effects.push({ type: 'cancel-long-press' });
    nextState = { ...nextState, press: undefined };
  }

  if (nextState.editBarDrag && event.pointer === nextState.editBarDrag.pointer) {
    const pos = nextState.editBarPos;
    if (pos && ctx.view.width > 0 && ctx.view.height > 0) {
      effects.push({
        type: 'save-edit-bar-pos',
        fraction: { x: pos.x / ctx.view.width, y: pos.y / ctx.view.height }
      });
    }

    return { state: { ...nextState, editBarDrag: undefined }, effects, handled: true };
  }

  const current = nextState.drag;
  if (!current || event.pointer !== current.pointer) {
    return { state: nextState, effects, handled: effects.length > 0 };
  }

  if (nextState.pending) {
    effects.push({ type: 'cancel-dwell' });
  }

  nextState = { ...nextState, pending: undefined, drag: undefined };
  let point = event.point;

  if (current.type === 'select') {
    const end = toViewPoint(point, ctx.view);
    const tapped = Math.hypot(end.x - current.start.x, end.y - current.start.y) < tapDistance;
    if (tapped) {
      effects.push({ type: 'open-panel', owner: undefined });
      return { state: { ...nextState, selected: new Set<string>() }, effects, handled: true };
    }

    const visible = computeVisible(ctx.board, undefined, ctx);
    const chosen = activeSelection(nextState.selected, { ...current, point: end }, visible, ctx.pitch);
    return { state: { ...nextState, selected: chosen }, effects, handled: true };
  }

  if (current.type === 'panel') {
    const tapped = Math.hypot(point.x - current.start.x, point.y - current.start.y) < tapDistance;
    if (tapped) {
      if (current.tappedPartId !== undefined) {
        const found = findPart(current.base, current.tappedPartId);
        let selected = nextState.selected;
        if (found) {
          selected = new Set([current.tappedPartId]);
        }

        if (found && (ownedPanel(current.base, current.tappedPartId) || ctx.policy?.ownedDefaults?.(found.part.kind))) {
          effects.push({ type: 'toggle-panel', partId: current.tappedPartId });
        }

        return { state: { ...nextState, selected }, effects, handled: true };
      }

      if (!current.owned) {
        effects.push({ type: 'open-panel', owner: undefined });
      }

      return { state: nextState, effects, handled: true };
    }

    if (ctx.editing && !current.owned && isOverDiscard(point, current, ctx.editing, ctx.catalogOpen, ctx.discardRect)) {
      const next = pruneOwned({
        ...current.base,
        panels: current.base.panels.filter((panel) => panel.id !== current.panel)
      });
      effects.push({ type: 'commit-board', board: next });
      return { state: { ...nextState, selected: new Set<string>() }, effects, handled: true };
    }

    if (current.joined) {
      const next = pruneOwned(pinPanels(ctx.pitch, current.joined.board, current.pinned, ctx.view));
      effects.push({ type: 'commit-board', board: next });
      const keptSelected = new Set([...nextState.selected].filter((id) => findPart(next, id) !== undefined));
      return { state: { ...nextState, selected: keptSelected }, effects, handled: true };
    }

    const next = panelDragResult({ ...current, point }, ctx);
    effects.push({ type: 'commit-board', board: next });
    return { state: nextState, effects, handled: true };
  }

  if (current.type === 'resize') {
    const ended = panelDragResult({ ...current, point }, ctx);
    const next = pinPanels(ctx.pitch, ended, current.pinned, ctx.view);
    effects.push({ type: 'commit-board', board: next });
    return { state: nextState, effects, handled: true };
  }

  // Part drag finish
  const tapped = Math.hypot(point.x - current.start.x, point.y - current.start.y) < tapDistance;
  const tappedId = tapped ? (current.pressed ?? (current.fromBox ? undefined : current.id)) : undefined;
  if (tappedId !== undefined) {
    const found = findPart(current.before, tappedId);
    let selected = nextState.selected;
    if (found) {
      selected = new Set([tappedId]);
    }

    if (found && (ownedPanel(current.before, tappedId) || ctx.policy?.ownedDefaults?.(found.part.kind))) {
      effects.push({ type: 'toggle-panel', partId: tappedId });
    }

    return { state: { ...nextState, selected }, effects, handled: true };
  }

  if (current.spawnAt) {
    nextState = { ...nextState, spawn: undefined };
    point = tapped ? current.spawnAt : point;
  } else if (tapped) {
    return { state: nextState, effects, handled: true };
  }

  const dropOverDiscard = isOverDiscard(point, current, ctx.editing, ctx.catalogOpen, ctx.discardRect);
  const dropPoint = dropOverDiscard || (current.spawnAt && tapped) ? point : current.settled;
  const drop = evaluatePartDrop(current, dropPoint, current.joinedTarget !== undefined, ctx);
  if (drop.where === 'discard' && current.fromBox) {
    return { state: nextState, effects, handled: true };
  }

  if (current.fromBox && !current.spawnAt && drop.where === 'board') {
    effects.push({ type: 'close-catalog' });
  }

  let next = drop.board;
  const defaults = current.fromBox ? ctx.policy?.ownedDefaults?.(current.kind) : undefined;
  if (defaults && findPart(next, current.id)) {
    const createId = ctx.createId ?? newId;
    const { parts } = unpackKit({ parts: defaults.parts, owned: [] });
    next = putPanel(next, {
      id: createId('panel'),
      at: { x: 0, y: 0 },
      owner: current.id,
      parts
    });
  }

  const committed = pruneOwned(pinPanels(ctx.pitch, next, current.pinned, ctx.view));
  effects.push({ type: 'commit-board', board: committed });
  const keptSelected = new Set([...nextState.selected].filter((id) => findPart(committed, id) !== undefined));
  return { state: { ...nextState, selected: keptSelected }, effects, handled: true };
}

function pointerCancelTransition(
  state: BoardInteractionState,
  event: Extract<BoardInteractionEvent, { type: 'pointer-cancel' }>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const effects: BoardInteractionEffect[] = [];
  let nextState = state;
  let handled = false;

  if (nextState.press && event.pointer === nextState.press.pointer) {
    effects.push({ type: 'cancel-long-press' });
    nextState = { ...nextState, press: undefined };
    handled = true;
  }

  if (nextState.editBarDrag && event.pointer === nextState.editBarDrag.pointer) {
    const pos = nextState.editBarPos;
    if (pos && ctx.view.width > 0 && ctx.view.height > 0) {
      effects.push({
        type: 'save-edit-bar-pos',
        fraction: { x: pos.x / ctx.view.width, y: pos.y / ctx.view.height }
      });
    }

    nextState = { ...nextState, editBarDrag: undefined };
    handled = true;
  }

  if (nextState.drag && event.pointer === nextState.drag.pointer) {
    if (nextState.pending) {
      effects.push({ type: 'cancel-dwell' });
    }

    nextState = { ...nextState, pending: undefined, drag: undefined };
    handled = true;
  }

  return { state: nextState, effects, handled };
}

function dwellTimeoutTransition(
  state: BoardInteractionState,
  event: Extract<BoardInteractionEvent, { type: 'dwell-timeout' }>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const pending = state.pending;
  if (!pending || pending.key !== event.key) {
    return { state, effects: [], handled: false };
  }

  const current = state.drag;
  const cleared = { ...state, pending: undefined };
  if (!current || current.pointer !== pending.pointer) {
    return { state: cleared, effects: [], handled: false };
  }

  if (pending.kind === 'panel-join' && current.type === 'panel') {
    const host = current.base.panels.find((candidate) => candidate.id === current.panel);
    if (!host) {
      return { state: cleared, effects: [], handled: false };
    }

    const latestPointer = toViewPoint(current.point, ctx.view);
    const target = findPanelJoinTarget(current, host, latestPointer, ctx);
    if (!target || target.panel.id !== pending.targetId) {
      return { state: cleared, effects: [], handled: false };
    }

    const merged = mergePanelIntoTarget(current, host, target, latestPointer, ctx.pitch, ctx.policy?.stretch);
    return {
      state: {
        ...cleared,
        drag: {
          ...current,
          dockPreview: undefined,
          hoverTarget: target.panel.id,
          joined: { targetId: target.panel.id, board: merged }
        }
      },
      effects: [],
      handled: true
    };
  }

  if ((pending.kind === 'part-join' || pending.kind === 'part-reorder') && current.type === 'part') {
    return {
      state: {
        ...cleared,
        drag: {
          ...current,
          settled: current.point,
          joinedTarget: pending.targetId,
          hoverTarget: undefined
        }
      },
      effects: [],
      handled: true
    };
  }

  return { state: cleared, effects: [], handled: false };
}

function longPressTimeoutTransition(
  state: BoardInteractionState,
  event: Extract<BoardInteractionEvent, { type: 'long-press-timeout' }>
): BoardInteractionResult {
  const press = state.press;
  if (!press || press.pointer !== event.pointer) {
    return { state, effects: [], handled: false };
  }

  const effects: BoardInteractionEffect[] = [];
  let drag = state.drag;
  let pending = state.pending;
  if (drag?.pointer === event.pointer) {
    if (pending) {
      effects.push({ type: 'cancel-dwell' });
      pending = undefined;
    }

    drag = undefined;
  }

  return {
    state: {
      ...state,
      press: undefined,
      drag,
      pending,
      spawn: { at: press.start, held: event.pointer }
    },
    effects,
    handled: true
  };
}

function escapeTransition(state: BoardInteractionState): BoardInteractionResult {
  if (!state.drag && !state.editBarDrag) {
    return { state, effects: [], handled: false };
  }

  const effects: BoardInteractionEffect[] = [];
  if (state.pending) {
    effects.push({ type: 'cancel-dwell' });
  }

  if (state.press) {
    effects.push({ type: 'cancel-long-press' });
  }

  return {
    state: {
      ...state,
      drag: undefined,
      pending: undefined,
      press: undefined,
      editBarPos: state.editBarDrag ? state.editBarDrag.origin : state.editBarPos,
      editBarDrag: undefined
    },
    effects,
    handled: true
  };
}

function workspaceSwitchTransition(state: BoardInteractionState): BoardInteractionResult {
  const effects: BoardInteractionEffect[] = [];
  if (state.pending) {
    effects.push({ type: 'cancel-dwell' });
  }

  if (state.press) {
    effects.push({ type: 'cancel-long-press' });
  }

  return {
    state: {
      ...state,
      drag: undefined,
      pending: undefined,
      press: undefined,
      selected: new Set<string>(),
      spawn: undefined,
      editBarDrag: undefined
    },
    effects,
    handled: true
  };
}

/** CSS pixels a press may move and still count as a tap. */
export const tapDistance = 6;

/** Milliseconds a still press on the bare drawing or a panel's free cells takes to open the spawn menu. */
export const longPressDelay = 420;

/**
 * Milliseconds a dragged panel or foreign part must dwell nearly still (< 0.5 * pitch) over another panel before
 * merging into it, preventing accidental panel explosions while crossing the screen.
 */
export const joinDelay = 550;

/**
 * Milliseconds a lifted part must rest over a spot before the parts in its way move aside, after Android's launcher:
 * passing over parts on the way somewhere else leaves them still.
 */
export const reorderDelay = 220;

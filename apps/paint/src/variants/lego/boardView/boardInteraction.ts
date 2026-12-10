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

/**
 * Reducer for the board's pointer, keyboard and timer input: returns the next state and the side effects for the host
 * to run, and reads no DOM. It is not referentially pure: lifts of new parts allocate fresh IDs, so replaying an event
 * gives different IDs. The host times `pending` and `press` itself: a new object starts a timer that ends in
 * `dwell-timeout` or `long-press-timeout`, and `undefined` stops it.
 */
export function reduceBoardInteraction(
  state: BoardInteractionState,
  event: BoardInteractionEvent,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  switch (event.type) {
    case 'start-new-part':
      return startNewPart(state, event, ctx);

    case 'start-kit-drag': {
      const block = unpackKit(event.kit);
      const { columns, rows } = partsBounds(block.parts);
      const part = { id: newId('block'), kind: 'kit', span: { columns, rows } };
      return startPartDrag(state, { ...event, part, fromBox: true, block }, ctx);
    }

    case 'start-resize':
      return begin(state, event.pointer, () => ({
        type: 'resize',
        pointer: event.pointer,
        point: event.point,
        start: event.point,
        base: ctx.board,
        pinned: computeOrigins(ctx.board, ctx),
        panel: event.panel,
        id: event.id,
        span: event.span
      }));

    case 'start-panel-drag':
      return startPanelDrag(state, event, ctx);

    case 'press-part':
      return pressPart(state, event, ctx);

    case 'select-part':
      return ctx.editing && !state.drag ? tapPart(state, ctx.board, event.partId, ctx) : ignore(state);

    case 'press-panel-rim': {
      if (!ctx.editing) {
        return ignore(state);
      }

      const started =
        event.panel.owner === undefined ? startPanelDrag(state, event, ctx) : startOwnedDrag(state, event, ctx);
      return armLongPress(started, event);
    }

    case 'press-board':
      return pressBoard(state, event, ctx);

    case 'open-spawn-menu':
      return state.spawn ? accept(state) : openSpawn(state, event.point, state.press?.pointer);

    case 'close-spawn-menu':
      return { state: { ...state, spawn: undefined }, effects: [], handled: state.spawn !== undefined };

    case 'start-edit-bar-drag':
      if (event.button !== 0 || !state.editBarPos) {
        return ignore(state);
      }

      return accept({
        ...state,
        editBarDrag: { pointer: event.pointer, start: event.point, origin: state.editBarPos }
      });

    case 'pointer-move':
      return pointerMove(state, event, ctx);

    case 'pointer-up':
      return pointerUp(state, event, ctx);

    case 'pointer-cancel': {
      const released = releasePress(state, event.pointer);
      if (released.editBarDrag?.pointer === event.pointer) {
        return endEditBarDrag(released, ctx);
      }

      if (released.drag?.pointer === event.pointer) {
        return accept({ ...released, pending: undefined, drag: undefined });
      }

      return { state: released, effects: [], handled: released !== state };
    }

    case 'dwell-timeout':
      return dwellTimeout(state, event, ctx);

    case 'long-press-timeout': {
      const press = state.press;
      return press?.pointer === event.pointer ? openSpawn(state, press.start, press.pointer) : ignore(state);
    }

    case 'escape':
      return escape(state, ctx);

    case 'toggle-dock': {
      const panel = ctx.board.panels.find((candidate) => candidate.id === event.panelId);
      const visible = panel && computeVisible(ctx.board, state.drag, ctx);
      const next =
        panel && visible && toggleDockPanelBoard(ctx.board, panel, visible, ctx.view, ctx.pitch, ctx.policy?.stretch);
      return next ? accept(state, [commit(next)]) : ignore(state);
    }
  }
}

/** Complete pure interaction state for `BoardView`. */
export type BoardInteractionState = {
  drag: Drag | undefined;
  /** The wait a lifted part or dragged panel rests on before pushing parts aside or merging; see `joinDelay`. */
  pending: PendingDwell | undefined;
  /** A still press waiting `longPressDelay` to open the spawn menu. */
  press: LongPressState | undefined;
  selected: ReadonlySet<string>;
  /** The open spawn menu: where it was opened, and the pointer of the press while it is held. */
  spawn: SpawnState | undefined;
  /** Where the floating Edit bar is in overlay pixels while editing. */
  editBarPos: Point | undefined;
  editBarDrag: EditBarDrag | undefined;
};

/** Any active board drag, owned by the pointer that started it. */
export type Drag = PartDrag | ResizeDrag | SelectDrag | PanelDrag;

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
  /**
   * Set when carrying a swatch off closed its open panel: the panel open before (`previous`) and the owner the close
   * left open (`closedTo`). Escape reopens `previous` only while `closedTo` is still open, so it never undoes a change
   * someone else made during the drag.
   */
  closedPanel?: { previous: string | undefined; closedTo: string | undefined };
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

/**
 * A wait of `delayMs` armed while the active drag rests over another panel or occupied cells. `key` names the spot
 * waited on, `origin` where the wait began, and `targetId` the panel it would join.
 */
export type PendingDwell = {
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

/** All inputs accepted by `reduceBoardInteraction`; points are page pixels. */
export type BoardInteractionEvent =
  /** A press on a catalog or spawn-menu tile, or a lift from another surface, that carries a new part of `kind`. */
  | {
      type: 'start-new-part';
      pointer: number;
      point: Point;
      kind: string;
      span?: Span;
      elementRect: Rect;
      spawnAt?: Point;
      /** Lifts a part of exactly `kind`, as `BoardControls.lift` does; otherwise `'floating'` lifts an empty plate. */
      literal?: boolean;
    }
  | { type: 'start-kit-drag'; pointer: number; point: Point; kit: Kit; elementRect: Rect; spawnAt?: Point }
  | { type: 'start-resize'; pointer: number; point: Point; panel: string; id: string; span: Span }
  /** A press on a floating panel's grip; `origin` is where the panel's cell (0, 0) lies in view pixels. */
  | ({ type: 'start-panel-drag' } & PanelPress)
  | { type: 'press-part'; pointer: number; point: Point; panel: Panel; part: Part; origin: Point; elementRect: Rect }
  /** Keyboard or assistive-technology activation of a part in edit mode, matching a pointer tap. */
  | { type: 'select-part'; partId: string }
  | ({ type: 'press-panel-rim'; button: number } & PanelPress)
  | { type: 'press-board'; pointer: number; button: number; point: Point }
  | { type: 'open-spawn-menu'; point: Point }
  | { type: 'close-spawn-menu' }
  | { type: 'start-edit-bar-drag'; pointer: number; button: number; point: Point }
  | { type: 'pointer-move'; pointer: number; point: Point }
  | { type: 'pointer-up'; pointer: number; point: Point }
  | { type: 'pointer-cancel'; pointer: number }
  | { type: 'dwell-timeout'; key: string }
  | { type: 'long-press-timeout'; pointer: number }
  /** Cancels the active drag or Edit bar drag, restoring the board and panels; unhandled while idle. */
  | { type: 'escape' }
  | { type: 'toggle-dock'; panelId: string };

type EventOf<Type extends BoardInteractionEvent['type']> = Extract<BoardInteractionEvent, { type: Type }>;

/**
 * The board and its environment as a transition sees them. The host may supply properties as getters computed on
 * first read, so a transition pays only for the layout reads (`view`, `discardRect`, `safeArea`) it makes.
 */
export type BoardInteractionContext = {
  board: Board;
  editing: boolean;
  catalogOpen: boolean;
  openPanel: string | undefined;
  view: BoardViewMetrics;
  pitch: number;
  cell: number;
  /** The discard capsule's page rect while it is shown. */
  discardRect: Rect | undefined;
  /** The area the Edit bar stays within, in overlay pixels. */
  safeArea: Rect;
  editBarSize: { width: number; height: number };
  policy?: PartPolicy;
};

/** Part metadata the transitions need from the part registry, kept apart so the reducer does not import it. */
export type PartPolicy = {
  /** Which parts stretch along a docked panel. */
  stretch?: StretchResolver;
  /** The span a new part of `kind` takes when the press names none. */
  defaultSpan?: (kind: string) => Span;
  /** The parts of the swatch panel a part of `kind` owns, if it owns one. */
  ownedDefaults?: (kind: string) => { parts: Kit['parts'] } | undefined;
};

/** Outcome of one pure state-machine step. */
export type BoardInteractionResult = {
  state: BoardInteractionState;
  effects: BoardInteractionEffect[];
  /** Whether the transition consumed the event (e.g. Escape cancelled a drag, or a drag started). */
  handled: boolean;
};

/** Side effects returned by `reduceBoardInteraction` for the host layer to execute. */
export type BoardInteractionEffect =
  | { type: 'commit-board'; board: Board }
  /** Opens the panel of swatch `owner`, or closes every swatch panel for `undefined`. */
  | { type: 'open-panel'; owner: string | undefined }
  /** Opens or closes the panel of swatch `partId` with its ancestor folders. */
  | { type: 'toggle-panel'; partId: string }
  | { type: 'close-catalog' }
  /** Keeps where the Edit bar was left, as fractions of the view. */
  | { type: 'save-edit-bar-pos'; fraction: Point };

/** Subset of `BoardInteractionContext` needed to evaluate the preview board during a drag. */
export type ShownBoardContext = Pick<
  BoardInteractionContext,
  'editing' | 'catalogOpen' | 'openPanel' | 'view' | 'pitch' | 'discardRect' | 'policy'
>;

/** Computes the board currently previewed on screen, incorporating any active drag state. */
export function shownBoard(board: Board, drag: Drag | undefined, ctx: ShownBoardContext): Board {
  if (!drag || drag.type === 'select') {
    return board;
  }

  if (drag.type === 'part') {
    return drag.carried
      ? evaluatePartDrop(drag, drag.settled, drag.joinedTarget !== undefined, ctx).board
      : drag.before;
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
  return drag?.type === 'part' || drag?.type === 'panel' ? drag.hoverTarget : undefined;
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
      panel.parts.filter((part) => overlap(dragged, partRect(pitch, part, frame.origin)) > 0).map((part) => part.id)
    )
  );
}

function startNewPart(
  state: BoardInteractionState,
  event: EventOf<'start-new-part'>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const span = event.span ?? ctx.policy?.defaultSpan?.(event.kind) ?? { columns: 1, rows: 1 };
  if (event.kind === 'floating' && !event.literal) {
    const part = { id: newId('panel'), kind: 'kit', span };
    return startPartDrag(
      state,
      { ...event, part, fromBox: true, block: { parts: [], panels: [], floating: true } },
      ctx
    );
  }

  return startPartDrag(state, { ...event, part: { id: newId('part'), kind: event.kind, span }, fromBox: true }, ctx);
}

/** A press that lifts `part`: where it was pressed, the pressed element's page rect, and where the part comes from. */
type PartLift = {
  pointer: number;
  point: Point;
  part: Lifted;
  elementRect: Rect;
  fromBox?: boolean;
  block?: CarriedBlock;
  spawnAt?: Point;
  /** Where the pointer holds the part, when the lift knows it better than the pressed element. */
  grab?: Point;
  /** The board the part is carried over, when the lift takes more than `part` off it. */
  base?: Board;
  pressed?: string;
};

function startPartDrag(state: BoardInteractionState, lift: PartLift, ctx: BoardInteractionContext) {
  return begin(state, lift.pointer, () => {
    const fromBox = lift.fromBox ?? false;
    const existing = findPart(ctx.board, lift.part.id);
    const cornerGrab = lift.block !== undefined || lift.spawnAt !== undefined;
    return {
      type: 'part',
      pointer: lift.pointer,
      point: lift.point,
      start: lift.point,
      grab: computeGrabOffset(
        lift.point,
        lift.elementRect,
        lift.part.span,
        ctx.cell,
        ctx.pitch,
        fromBox,
        cornerGrab,
        lift.grab
      ),
      settled: lift.point,
      base: lift.base ?? (existing ? removePart(ctx.board, lift.part.id) : ctx.board),
      before: ctx.board,
      pinned: computeOrigins(ctx.board, ctx),
      sourcePanel: existing?.panel.id,
      newPanel: newId('panel'),
      fromBox,
      block: lift.block,
      spawnAt: lift.spawnAt,
      pressed: lift.pressed,
      carried: false,
      ...lift.part
    };
  });
}

/**
 * Starts the drag `build` makes for `pointer`'s press unless another pointer's drag is under way, so a free hand cannot
 * take over what the pen carries, and drops the wait a last drag left. `build` returning `undefined` starts none.
 */
function begin(state: BoardInteractionState, pointer: number, build: () => Drag | undefined): BoardInteractionResult {
  if (state.drag && state.drag.pointer !== pointer) {
    return ignore(state);
  }

  const drag = build();
  return {
    state: { ...state, pending: undefined, drag: drag ?? state.drag },
    effects: [],
    handled: drag !== undefined
  };
}

/** A press that moves a whole panel whose cell (0, 0) lies at `origin` in view pixels. */
type PanelPress = { pointer: number; point: Point; panel: Panel; origin: Point; tappedPartId?: string };

function startPanelDrag(state: BoardInteractionState, press: PanelPress, ctx: BoardInteractionContext) {
  return begin(state, press.pointer, () => ({
    ...panelDragStart(press, ctx),
    tappedPartId: press.tappedPartId,
    dockPreview: press.panel.dock
  }));
}

/** Moves a swatch's panel, which keeps to its swatch by a cell offset from it. */
function startOwnedDrag(state: BoardInteractionState, press: PanelPress, ctx: BoardInteractionContext) {
  return begin(state, press.pointer, () => {
    const owner = press.panel.owner;
    const host = computeVisible(ctx.board, state.drag, ctx).find((entry) =>
      entry.panel.parts.some((part) => part.id === owner)
    );
    const anchor = host?.panel.parts.find((part) => part.id === owner);
    if (press.panel.parts.length === 0 || !host || !anchor) {
      return undefined;
    }

    const origin = host.frame.origin;
    const at = { x: origin.x + anchor.cell.column * ctx.pitch, y: origin.y + anchor.cell.row * ctx.pitch };
    return { ...panelDragStart(press, ctx), owned: { anchor: at } };
  });
}

function panelDragStart(press: PanelPress, ctx: BoardInteractionContext): PanelDrag {
  const pressed = toViewPoint(press.point, ctx.view);
  return {
    type: 'panel',
    pointer: press.pointer,
    point: press.point,
    start: press.point,
    grab: { x: pressed.x - press.origin.x, y: pressed.y - press.origin.y },
    base: ctx.board,
    pinned: computeOrigins(ctx.board, ctx),
    panel: press.panel.id,
    carried: false
  };
}

/**
 * A press on a part while editing: a selected part carries the selection (moving its panel when the selection is the
 * whole panel), a single free part moves its plate, and any other part lifts alone.
 */
function pressPart(
  state: BoardInteractionState,
  event: EventOf<'press-part'>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  if (!ctx.editing) {
    return ignore(state);
  }

  const selection = activeSelection(state.selected, state.drag, computeVisible(ctx.board, state.drag, ctx), ctx.pitch);
  const press = { ...event, tappedPartId: event.part.id };
  if (selection.has(event.part.id)) {
    return selectedWholePanel(ctx.board, selection)?.id === event.panel.id
      ? startPanelDrag(state, press, ctx)
      : startSelectionDrag(state, event.pointer, event.point, event.part.id, ctx);
  }

  if (event.panel.parts.length === 1 && event.panel.owner === undefined) {
    return startPanelDrag(state, press, ctx);
  }

  return startPartDrag(state, event, ctx);
}

/**
 * A press on the bare drawing: inside the selection's outline it carries the selection, elsewhere it starts a band.
 * Either way a still primary press may open the spawn menu.
 */
function pressBoard(
  state: BoardInteractionState,
  event: EventOf<'press-board'>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const visible = computeVisible(ctx.board, state.drag, ctx);
  const selection = activeSelection(state.selected, state.drag, visible, ctx.pitch);
  const outline = state.drag?.type === 'part' ? undefined : selectionRect(visible, selection, ctx.pitch);
  const at = toViewPoint(event.point, ctx.view);
  if (!outline || overlap({ left: at.x, top: at.y, width: 1, height: 1 }, outline) <= 0) {
    const band = (): SelectDrag => ({ type: 'select', pointer: event.pointer, point: at, start: at, base: ctx.board });
    return armLongPress(begin(state, event.pointer, band), event);
  }

  const whole = selectedWholePanel(ctx.board, selection);
  const entry = whole && visible.find((candidate) => candidate.panel.id === whole.id);
  const started =
    whole && entry
      ? startPanelDrag(state, { ...event, panel: whole, origin: entry.frame.origin }, ctx)
      : startSelectionDrag(state, event.pointer, event.point, undefined, ctx);
  return armLongPress(started, event);
}

/** Carries the selected parts as one block, `pressed` being the selected part the press was on. */
function startSelectionDrag(
  state: BoardInteractionState,
  pointer: number,
  point: Point,
  pressed: string | undefined,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const block = selectionBlock(computeVisible(ctx.board, state.drag, ctx), state.selected, ctx.pitch);
  if (!block) {
    return ignore(state);
  }

  const at = toViewPoint(point, ctx.view);
  return startPartDrag(
    state,
    {
      pointer,
      point,
      pressed,
      part: { id: newId('block'), kind: 'kit', span: block.span },
      elementRect: { left: 0, top: 0, width: 0, height: 0 },
      block: { parts: block.parts, panels: [] },
      grab: { x: at.x - block.origin.x, y: at.y - block.origin.y },
      base: block.ids.reduce((next, id) => removePart(next, id), ctx.board)
    },
    ctx
  );
}

/** Arms the spawn menu's long press for a primary `press`, keeping `result`'s outcome. */
function armLongPress(result: BoardInteractionResult, press: { pointer: number; button: number; point: Point }) {
  if (press.button !== 0) {
    return result;
  }

  return { ...result, state: { ...result.state, press: { pointer: press.pointer, start: press.point } } };
}

/** Opens the spawn menu at `at`, dropping the drag of the `held` press that opened it. */
function openSpawn(state: BoardInteractionState, at: Point, held: number | undefined): BoardInteractionResult {
  const dropped = held !== undefined && state.drag?.pointer === held ? { drag: undefined, pending: undefined } : {};
  return accept({ ...state, ...dropped, press: undefined, spawn: { at, held } });
}

function pointerMove(
  state: BoardInteractionState,
  event: EventOf<'pointer-move'>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const { pointer, point } = event;
  const press = state.press;
  const next =
    press?.pointer === pointer && distance(point, press.start) >= tapDistance ? { ...state, press: undefined } : state;
  const bar = next.editBarDrag;
  if (bar?.pointer === pointer) {
    const moved = { x: bar.origin.x + point.x - bar.start.x, y: bar.origin.y + point.y - bar.start.y };
    return accept({ ...next, editBarPos: clampEditBar(moved, ctx.editBarSize, ctx.safeArea) });
  }

  const current = next.drag;
  if (!current || current.pointer !== pointer) {
    return { state: next, effects: [], handled: next !== state };
  }

  switch (current.type) {
    case 'select':
      return accept({ ...next, drag: { ...current, point: toViewPoint(point, ctx.view) } });

    case 'resize':
      return accept({ ...next, drag: { ...current, point } });

    case 'panel':
      return movePanelDrag(next, current, point, ctx);

    case 'part':
      return movePartDrag(next, current, point, ctx);
  }
}

/**
 * Follows a panel drag: previews a dock at a screen edge, and over another panel waits `joinDelay` before showing the
 * panel merged into it.
 */
function movePanelDrag(
  state: BoardInteractionState,
  current: PanelDrag,
  point: Point,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const carried = current.carried || distance(point, current.start) >= tapDistance;
  const follow = (pending: PendingDwell | undefined, patch: Partial<PanelDrag>) =>
    accept({ ...state, pending, drag: { ...current, point, carried, ...patch } });
  const panel = current.base.panels.find((candidate) => candidate.id === current.panel);
  if (current.owned || !ctx.editing || !panel) {
    return follow(state.pending, {});
  }

  const still = { dockPreview: undefined, hoverTarget: undefined, joined: undefined };
  if (isOverDiscard(point, current, ctx.editing, ctx.catalogOpen, ctx.discardRect)) {
    return follow(undefined, still);
  }

  const stretch = ctx.policy?.stretch;
  const pointer = toViewPoint(point, ctx.view);
  const layout = dockedLayout(ctx.pitch, { ...panel, dock: undefined }, ctx.view, stretch);
  const rect = frameAt(ctx.pitch, layout, { x: 0, y: 0 }).rect;
  const left = pointer.x - current.grab.x + rect.left;
  const dockPreview = resolveDockPreview(
    current.dockPreview,
    left,
    left + rect.width,
    ctx.view.width,
    ctx.pitch,
    (side) => canDock(ctx.pitch, current.base, panel.id, side, ctx.view, stretch)
  );

  // Free panels can intentionally merge into another panel by dwelling `joinDelay` over it. Over a docked panel
  // that wins over docking beside it: the pointer there is at the screen edge, where a dock would preview too.
  const target = carried && !panel.floating ? findPanelJoinTarget(current, panel, pointer, ctx) : undefined;
  if (!target || (dockPreview && !target.panel.dock)) {
    return follow(undefined, { ...still, dockPreview });
  }

  const targetId = target.panel.id;
  if (current.joined?.targetId === targetId) {
    const board = mergePanelIntoTarget(current, panel, target, pointer, ctx.pitch, stretch);
    return follow(state.pending, { dockPreview: undefined, hoverTarget: targetId, joined: { targetId, board } });
  }

  const pending = dwell(state.pending, `panel-join:${targetId}`, point, targetId, joinDelay, ctx.pitch * 0.5);
  return follow(pending, { dockPreview: undefined, hoverTarget: targetId, joined: undefined });
}

/**
 * Follows a lifted part: a drop that would push or grow a foreign panel waits `joinDelay`, one that would push parts
 * aside waits `reorderDelay`, and a free spot shows at once. Carrying a swatch off closes its panel.
 */
function movePartDrag(
  state: BoardInteractionState,
  current: PartDrag,
  point: Point,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const moved = distance(point, current.start) >= tapDistance;
  const effects: BoardInteractionEffect[] = [];
  let closedPanel = current.closedPanel;
  if (moved && ctx.openPanel !== undefined && openChain(current.before, ctx.openPanel).has(current.id)) {
    const owner = findPart(current.before, current.id)?.panel.owner;
    effects.push({ type: 'open-panel', owner });
    closedPanel ??= { previous: ctx.openPanel, closedTo: owner };
  }

  const carried = current.carried || moved;
  const follow = (pending: PendingDwell | undefined, patch: Partial<PartDrag>): BoardInteractionResult => ({
    state: { ...state, pending, drag: { ...current, point, carried, closedPanel, ...patch } },
    effects,
    handled: true
  });
  const drop = evaluatePartDrop(current, point, true, ctx);
  const targetId = drop.targetId;
  const joined = targetId !== undefined && current.joinedTarget === targetId;
  if (targetId !== undefined && targetId !== current.sourcePanel && (drop.pushes || drop.expands) && !joined) {
    const pending = dwell(state.pending, `part-join:${targetId}`, point, targetId, joinDelay, ctx.pitch * 0.5);
    return follow(pending, { settled: point, joinedTarget: undefined, hoverTarget: targetId });
  }

  if (!drop.pushes) {
    return follow(undefined, { settled: point, joinedTarget: targetId, hoverTarget: undefined });
  }

  return follow(dwell(state.pending, drop.key, point, targetId, reorderDelay), { hoverTarget: undefined });
}

/**
 * The wait on `key`: the running one while the pointer stays within `drift` of where it began, else a new one from
 * `point`, which the host times anew.
 */
function dwell(
  running: PendingDwell | undefined,
  key: string,
  point: Point,
  targetId: string | undefined,
  delayMs: number,
  drift = Infinity
): PendingDwell {
  if (running?.key === key && distance(point, running.origin) < drift) {
    return running;
  }

  return { key, origin: point, targetId, delayMs };
}

function pointerUp(
  state: BoardInteractionState,
  event: EventOf<'pointer-up'>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const released = releasePress(state, event.pointer);
  if (released.editBarDrag?.pointer === event.pointer) {
    return endEditBarDrag(released, ctx);
  }

  const current = released.drag;
  if (!current || current.pointer !== event.pointer) {
    return { state: released, effects: [], handled: released !== state };
  }

  const next = { ...released, pending: undefined, drag: undefined };
  switch (current.type) {
    case 'select':
      return endBand(next, current, event.point, ctx);

    case 'panel':
      return endPanelDrag(next, current, event.point, ctx);

    case 'resize': {
      const ended = panelDragResult({ ...current, point: event.point }, ctx);
      return accept(next, [commit(pinPanels(ctx.pitch, ended, current.pinned, ctx.view))]);
    }

    case 'part':
      return endPartDrag(next, current, event.point, ctx);
  }
}

function releasePress(state: BoardInteractionState, pointer: number): BoardInteractionState {
  return state.press?.pointer === pointer ? { ...state, press: undefined } : state;
}

/** Ends the Edit bar drag where the bar is, keeping its spot as fractions of the view. */
function endEditBarDrag(state: BoardInteractionState, ctx: BoardInteractionContext): BoardInteractionResult {
  const pos = state.editBarPos;
  const { width, height } = ctx.view;
  const effects: BoardInteractionEffect[] =
    pos && width > 0 && height > 0
      ? [{ type: 'save-edit-bar-pos', fraction: { x: pos.x / width, y: pos.y / height } }]
      : [];
  return accept({ ...state, editBarDrag: undefined }, effects);
}

/** Ends a band: a tap clears the selection and closes swatch panels; a drag selects the parts it touched. */
function endBand(state: BoardInteractionState, band: SelectDrag, point: Point, ctx: BoardInteractionContext) {
  const end = toViewPoint(point, ctx.view);
  if (distance(end, band.start) < tapDistance) {
    return accept({ ...state, selected: new Set<string>() }, [{ type: 'open-panel', owner: undefined }]);
  }

  const visible = computeVisible(ctx.board, undefined, ctx);
  return accept({ ...state, selected: activeSelection(state.selected, { ...band, point: end }, visible, ctx.pitch) });
}

/**
 * Ends a panel drag: a tap selects the pressed part or closes swatch panels, a drop on the discard capsule removes the
 * panel, and any other drop commits the merge, dock or move.
 */
function endPanelDrag(
  state: BoardInteractionState,
  current: PanelDrag,
  point: Point,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  if (distance(point, current.start) < tapDistance) {
    if (current.tappedPartId !== undefined) {
      return tapPart(state, current.base, current.tappedPartId, ctx);
    }

    return accept(state, current.owned ? [] : [{ type: 'open-panel', owner: undefined }]);
  }

  if (ctx.editing && !current.owned && isOverDiscard(point, current, ctx.editing, ctx.catalogOpen, ctx.discardRect)) {
    const next = pruneOwned({
      ...current.base,
      panels: current.base.panels.filter((panel) => panel.id !== current.panel)
    });
    return accept({ ...state, selected: new Set<string>() }, [commit(next)]);
  }

  if (current.joined) {
    const next = pruneOwned(pinPanels(ctx.pitch, current.joined.board, current.pinned, ctx.view));
    return accept({ ...state, selected: existing(state.selected, next) }, [commit(next)]);
  }

  return accept(state, [commit(panelDragResult({ ...current, point }, ctx))]);
}

/** A tap on part `id` of `board`: selects it alone and toggles its swatch panel, if it has or makes one. */
function tapPart(state: BoardInteractionState, board: Board, id: string, ctx: BoardInteractionContext) {
  const found = findPart(board, id);
  if (!found) {
    return accept(state);
  }

  const toggles = ownedPanel(board, id) || ctx.policy?.ownedDefaults?.(found.part.kind);
  return accept({ ...state, selected: new Set([id]) }, toggles ? [{ type: 'toggle-panel', partId: id }] : []);
}

/**
 * Ends a part drag: a tap selects the part; a part tapped in the spawn menu lands where the menu was opened, one
 * tapped in the catalog stays there; a new part dropped on the discard capsule is dropped; any other drop commits.
 */
function endPartDrag(
  state: BoardInteractionState,
  current: PartDrag,
  point: Point,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const tapped = distance(point, current.start) < tapDistance;
  const tappedId = tapped ? (current.pressed ?? (current.fromBox ? undefined : current.id)) : undefined;
  if (tappedId !== undefined) {
    return tapPart(state, current.before, tappedId, ctx);
  }

  if (tapped && !current.spawnAt) {
    return accept(state);
  }

  const next = current.spawnAt ? { ...state, spawn: undefined } : state;
  const at = tapped && current.spawnAt ? current.spawnAt : point;
  const overDiscard = isOverDiscard(at, current, ctx.editing, ctx.catalogOpen, ctx.discardRect);
  const drop = evaluatePartDrop(
    current,
    overDiscard || tapped ? at : current.settled,
    current.joinedTarget !== undefined,
    ctx
  );
  if (drop.where === 'discard' && current.fromBox) {
    return accept(next);
  }

  const effects: BoardInteractionEffect[] =
    current.fromBox && !current.spawnAt && drop.where === 'board' ? [{ type: 'close-catalog' }] : [];
  const defaults = current.fromBox ? ctx.policy?.ownedDefaults?.(current.kind) : undefined;
  const landed =
    defaults && findPart(drop.board, current.id)
      ? putPanel(drop.board, {
          id: newId('panel'),
          at: { x: 0, y: 0 },
          owner: current.id,
          parts: unpackKit({ parts: defaults.parts, owned: [] }).parts
        })
      : drop.board;
  const committed = pruneOwned(pinPanels(ctx.pitch, landed, current.pinned, ctx.view));
  return accept({ ...next, selected: existing(next.selected, committed) }, [...effects, commit(committed)]);
}

function dwellTimeout(
  state: BoardInteractionState,
  event: EventOf<'dwell-timeout'>,
  ctx: BoardInteractionContext
): BoardInteractionResult {
  const pending = state.pending;
  if (!pending || pending.key !== event.key) {
    return ignore(state);
  }

  const cleared = { ...state, pending: undefined };
  const current = state.drag;
  if (current?.type === 'part') {
    return accept({
      ...cleared,
      drag: { ...current, settled: current.point, joinedTarget: pending.targetId, hoverTarget: undefined }
    });
  }

  const host = current?.type === 'panel' && current.base.panels.find((candidate) => candidate.id === current.panel);
  if (current?.type !== 'panel' || !host) {
    return ignore(cleared);
  }

  const pointer = toViewPoint(current.point, ctx.view);
  const target = findPanelJoinTarget(current, host, pointer, ctx);
  if (!target || target.panel.id !== pending.targetId) {
    return ignore(cleared);
  }

  const board = mergePanelIntoTarget(current, host, target, pointer, ctx.pitch, ctx.policy?.stretch);
  return accept({
    ...cleared,
    drag: {
      ...current,
      dockPreview: undefined,
      hoverTarget: target.panel.id,
      joined: { targetId: target.panel.id, board }
    }
  });
}

/**
 * Cancels the active drag or Edit bar drag: the board shows as it was, a swatch panel the carry closed opens again, a
 * spawn menu the part came from closes, and the Edit bar returns to where its drag began.
 */
function escape(state: BoardInteractionState, ctx: BoardInteractionContext): BoardInteractionResult {
  const { drag, editBarDrag } = state;
  if (!drag && !editBarDrag) {
    return ignore(state);
  }

  const lifted = drag?.type === 'part' ? drag : undefined;
  const closed = lifted?.closedPanel;
  const effects: BoardInteractionEffect[] =
    closed && closed.closedTo === ctx.openPanel ? [{ type: 'open-panel', owner: closed.previous }] : [];
  return accept(
    {
      ...state,
      drag: undefined,
      pending: undefined,
      press: undefined,
      spawn: lifted?.spawnAt ? undefined : state.spawn,
      editBarPos: editBarDrag ? editBarDrag.origin : state.editBarPos,
      editBarDrag: undefined
    },
    effects
  );
}

/** The board a resize or panel drag would produce if ended right now. */
function panelDragResult(
  drag: ResizeDrag | PanelDrag,
  ctx: Pick<BoardInteractionContext, 'view' | 'pitch' | 'policy'>
) {
  const stretch = ctx.policy?.stretch;
  const panel = drag.base.panels.find((candidate) => candidate.id === drag.panel);
  if (!panel) {
    return drag.base;
  }

  if (drag.type === 'resize') {
    const span = spanAfter(ctx.pitch, drag.span, { x: drag.point.x - drag.start.x, y: drag.point.y - drag.start.y });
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

  const pointer = toViewPoint(drag.point, ctx.view);
  if (drag.owned) {
    const offset = {
      column: Math.round((pointer.x - drag.grab.x - drag.owned.anchor.x) / ctx.pitch),
      row: Math.round((pointer.y - drag.grab.y - drag.owned.anchor.y) / ctx.pitch)
    };
    return replacePanel(drag.base, panel.id, { ...panel, offset });
  }

  const undocked = dockedLayout(ctx.pitch, { ...panel, dock: undefined }, ctx.view, stretch);
  const offset = frameAt(ctx.pitch, undocked, { x: 0, y: 0 }).rect;
  const at = {
    x: (pointer.x - drag.grab.x + (panel.floating ? offset.left : 0)) / ctx.view.width,
    y: (pointer.y - drag.grab.y + (panel.floating ? offset.top : 0)) / ctx.view.height
  };
  const dock = drag.dockPreview;
  return replacePanel(drag.base, panel.id, { ...panel, at: dock ? panel.at : at, dock });
}

/**
 * Evaluates where a lifted part or block held at `point` would land: the resulting board, whether it lands on the
 * `board` or `discard`, a spot `key`, target panel id, and whether it `pushes` or `expands` an existing panel.
 */
function evaluatePartDrop(drag: PartDrag, point: Point, allowJoin: boolean, ctx: ShownBoardContext) {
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
    return { where: 'board' as const, ...placeOn(target.panel, nearestCell(pitch, target.frame.origin, corner)) };
  }

  const placedAt = { x: corner.x / view.width, y: corner.y / view.height };
  const parts = drag.block ? drag.block.parts : [{ ...part, cell: { column: 0, row: 0 } }];
  const landed = { id: drag.newPanel, at: placedAt, parts, floating: drag.block?.floating };
  return {
    where: 'board' as const,
    board: withOwned(
      { ...drag.base, panels: [...drag.base.panels, landed] },
      panelFrame(pitch, landed, view, true, undefined, stretch).rect
    ),
    key: 'new',
    targetId: target?.panel.id,
    pushes: false,
    expands: false
  };
}

/** Finds another panel under `pointer` (within its `0.5 * pitch` halo) that can accept `panel`'s parts. */
function findPanelJoinTarget(
  drag: PanelDrag,
  panel: Panel,
  pointer: Point,
  ctx: BoardInteractionContext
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
function mergePanelIntoTarget(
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

/** Where each visible panel of `board` has its cell (0, 0), to pin panels in place while a drag goes on. */
function computeOrigins(board: Board, ctx: BoardInteractionContext): ReadonlyMap<string, Point> {
  const frames = visiblePanels(ctx.pitch, board, ctx.openPanel, ctx.editing, ctx.view, undefined, ctx.policy?.stretch);
  return new Map(frames.map(({ panel, frame }) => [panel.id, frame.origin]));
}

/** The panels shown for `board` with `drag` applied, where they show. */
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

/** The ids of `selected` still on `board`. */
function existing(selected: ReadonlySet<string>, board: Board): ReadonlySet<string> {
  return new Set([...selected].filter((id) => findPart(board, id) !== undefined));
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function commit(board: Board): BoardInteractionEffect {
  return { type: 'commit-board', board };
}

function accept(state: BoardInteractionState, effects: BoardInteractionEffect[] = []): BoardInteractionResult {
  return { state, effects, handled: true };
}

function ignore(state: BoardInteractionState): BoardInteractionResult {
  return { state, effects: [], handled: false };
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

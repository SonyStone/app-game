import { paintDebugEnabled } from '@app-game/paint-core/paintDebugEnabled';
import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import type { PaintSession } from '../../../features/session';
import { jsonSetting, settingsKeys, settingsStore, textSetting } from '../../../shared/settings/settingsStore';
import {
  findPart,
  freeSpot,
  newId,
  panelPadding,
  partData,
  putPanel,
  safeArea,
  type Board,
  type Panel,
  type Part,
  type Point,
  type Rect,
  type Span
} from '../board';
import { joinsAttribute, partJoins } from '../fusion';
import { useGrid } from '../grid';
import { nameKit } from '../kitNames';
import { type createKits, type Kit } from '../kits';
import { currentKind, kindLabel, partDefaultSpan, partDefinition, partGroup, partLooks, partStretch } from '../parts';
import type { CatalogTarget } from '../PartsTray';
import { openChain, visiblePanels } from '../windows';
import type { BoardStore, WorkspaceControls } from '../workspaces';
import {
  computeInitialEditBarSpot,
  defaultEditBarHeight,
  defaultEditBarWidth,
  dockActionForPanel,
  duplicateSelectedBoard,
  editBarViewRect,
  putAwaySelectedBoard,
  selectedWholePanel,
  selectionBlock,
  selectionRect,
  type BoardViewMetrics
} from './boardGeometry';
import {
  activeBandRect,
  activeSelection,
  carriedPartIds,
  isOverDiscard,
  isPartCarried,
  joinHoverTarget,
  longPressDelay,
  pinnedOrigins,
  reduceBoardInteraction,
  shownBoard,
  type BoardInteractionContext,
  type BoardInteractionEffect,
  type BoardInteractionEvent,
  type BoardInteractionResult,
  type BoardInteractionState,
  type Drag,
  type PartPolicy,
  type SpawnState
} from './boardInteraction';

/** Reactive inputs for `createBoardInteraction`, reading live props via accessors. */
export type BoardInteractionOptions = {
  board: BoardStore;
  /** A switch of the active workspace drops the drag, the selection, the spawn menu and every running wait. */
  workspaces: () => WorkspaceControls | undefined;
  kits: ReturnType<typeof createKits>;
  session: {
    host: Pick<PaintSession['host'], 'size'>;
    tools: Pick<PaintSession['tools'], 'library' | 'current'>;
  };
  /** Leaving edit mode clears the selection, the spawn menu and the Edit bar. */
  editing: () => boolean;
  catalog: () => CatalogTarget | undefined;
  openPanel: () => string | undefined;
  onOpenPanel: (owner: string | undefined) => void;
  onCloseCatalog: () => void;
};

/**
 * Connects the pure `boardInteraction` reducer to Solid signals, window listeners, timers, and the persisted board UI
 * preferences, and derives what `BoardView` renders. Window listeners stay idle unless a drag, Edit bar drag or long
 * press is under way, so canvas strokes cost nothing here. Escape during a drag cancels it and is not passed on.
 */
export function createBoardInteraction(options: BoardInteractionOptions) {
  const grid = useGrid();
  const [layer, setLayer] = createSignal<HTMLElement>();
  const [discardZone, setDiscardZone] = createSignal<HTMLElement>();
  const [editBar, setEditBar] = createSignal<HTMLElement>();
  const editBarMeasured = createElementSize(editBar);

  /** The active drag; dropped on a workspace switch because the board it began on is no longer shown. */
  const [drag, setDrag] = createSignal<Drag | undefined>(() => {
    void options.workspaces()?.active();
    return undefined;
  });

  /** Kit id flashed briefly after saving or matching a kept kit. */
  const [flashKit, setFlashKit] = createSignal<string>();
  let flashTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(flashTimer));

  /** Selected part ids, cleared when leaving edit mode or switching workspaces. */
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(() => {
    void options.editing();
    void options.workspaces()?.active();
    return new Set<string>();
  });

  /** Whether the edit-mode hint has already been learned on this device. */
  const alreadyLearned = settingsStore.read(editHintSeen);
  const hinted = createMemo<boolean>((previous) => alreadyLearned || previous || selected().size > 0);
  if (!alreadyLearned) {
    createEffect(hinted, (learned) => {
      if (learned) {
        settingsStore.write(editHintSeen, true);
      }
    });
  }

  /** Open spawn menu anchor and held pointer id; cleared when leaving edit mode or switching workspaces. */
  const [spawn, setSpawn] = createSignal<SpawnState | undefined>(() => {
    void options.editing();
    void options.workspaces()?.active();
    return undefined;
  });

  /** The view's size, always 1:1 with the drawing, and where the board lies on the page. */
  const view = (): BoardViewMetrics => {
    const { width, height } = options.session.host.size();
    const rect = layer()?.getBoundingClientRect();
    return { left: rect?.left ?? 0, top: rect?.top ?? 0, width, height };
  };

  /** Where the layer containing the ghost, Edit bar, and menus starts on the page. */
  const overlay = (): Point => {
    const rect = layer()?.parentElement?.getBoundingClientRect();
    return { x: rect?.left ?? 0, y: rect?.top ?? 0 };
  };

  const editBarSize = () => ({
    width: editBarMeasured.width || defaultEditBarWidth,
    height: editBarMeasured.height || defaultEditBarHeight
  });

  /** Position of the floating Edit bar in overlay pixels while editing. */
  const [editBarPos, setEditBarPos] = createSignal<Point | undefined>(() =>
    options.editing()
      ? untrack(() =>
          computeInitialEditBarSpot(
            grid.pitch(),
            options.board.latest(),
            view(),
            editBarSize(),
            settingsStore.read(editBarPosition),
            grid.minimumSpan,
            partStretch
          )
        )
      : undefined
  );

  const discardRect = (): Rect | undefined => {
    const rect = discardZone()?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return undefined;
    }

    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  };

  /** The reducer's view of the board, each input computed only if a transition reads it. */
  const context = (): BoardInteractionContext =>
    lazily<BoardInteractionContext>({
      board: () => options.board.latest(),
      editing: () => options.editing(),
      catalogOpen: () => options.catalog() !== undefined,
      openPanel: () => options.openPanel(),
      view,
      pitch: () => grid.pitch(),
      cell: () => grid.cell(),
      discardRect,
      safeArea: (): Rect => untrack(boardSafeArea),
      editBarSize,
      policy: () => partPolicy
    });

  const shown = createMemo((): Board => {
    const current = drag();
    return current ? shownBoard(options.board.board(), current, context()) : options.board.board();
  });

  const visible = createMemo(() =>
    visiblePanels(
      grid.pitch(),
      shown(),
      options.openPanel(),
      options.editing(),
      view(),
      pinnedOrigins(drag()),
      partStretch
    )
  );

  const boardSafeArea = createMemo(() => safeArea(grid.pitch(), shown(), view(), options.editing(), partStretch));

  const lifted = () => {
    const current = drag();
    return current?.type === 'part' ? current : undefined;
  };

  const selection = createMemo<ReadonlySet<string>>(() => activeSelection(selected(), drag(), visible(), grid.pitch()));

  const sizable = () => {
    const ids = selection();
    if (!options.editing() || activeBandRect(drag()) || lifted() || ids.size !== 1) {
      return undefined;
    }

    return findPart(shown(), [...ids][0]!);
  };

  const chain = () => openChain(options.board.board(), options.openPanel());
  const wholeSelected = () => selectedWholePanel(options.board.board(), selection());

  // The waits of the reducer's state, timed here: a new `pending` or `press` starts a timer, `undefined` stops it.
  let pending: BoardInteractionState['pending'];
  let dwellTimer: ReturnType<typeof setTimeout> | undefined;
  let press: BoardInteractionState['press'];
  let longPressTimer: ReturnType<typeof setTimeout> | undefined;
  let editBarDrag: BoardInteractionState['editBarDrag'];

  const stopDwell = () => {
    clearTimeout(dwellTimer);
    pending = undefined;
  };

  const stopLongPress = () => {
    clearTimeout(longPressTimer);
    press = undefined;
  };

  onCleanup(() => {
    stopDwell();
    stopLongPress();
  });

  createEffect(
    () => options.workspaces()?.active(),
    () => {
      stopDwell();
      stopLongPress();
      editBarDrag = undefined;
    }
  );

  createEffect(
    () => options.editing(),
    (isEditing) => {
      if (!isEditing) {
        stopLongPress();
        editBarDrag = undefined;
      }
    }
  );

  const dispatch = (event: BoardInteractionEvent): BoardInteractionResult => {
    const prev: BoardInteractionState = {
      drag: untrack(drag),
      pending,
      press,
      selected: untrack(selected),
      spawn: untrack(spawn),
      editBarPos: untrack(editBarPos),
      editBarDrag
    };
    const outcome = reduceBoardInteraction(prev, event, context());
    const next = outcome.state;

    if (next.pending !== prev.pending) {
      clearTimeout(dwellTimer);
      const wait = next.pending;
      if (wait) {
        dwellTimer = setTimeout(() => dispatch({ type: 'dwell-timeout', key: wait.key }), wait.delayMs);
      }
    }

    if (next.press !== prev.press) {
      clearTimeout(longPressTimer);
      const held = next.press;
      if (held) {
        longPressTimer = setTimeout(
          () => dispatch({ type: 'long-press-timeout', pointer: held.pointer }),
          longPressDelay
        );
      }
    }

    pending = next.pending;
    press = next.press;
    editBarDrag = next.editBarDrag;

    if (next.drag !== prev.drag) {
      setDrag(next.drag);
    }

    if (next.selected !== prev.selected) {
      setSelected(next.selected);
    }

    if (next.spawn !== prev.spawn) {
      setSpawn(next.spawn);
    }

    if (next.editBarPos !== prev.editBarPos) {
      setEditBarPos(next.editBarPos);
    }

    for (const effect of outcome.effects) {
      runEffect(effect);
    }

    return outcome;
  };

  const runEffect = (effect: BoardInteractionEffect) => {
    switch (effect.type) {
      case 'commit-board':
        options.board.set(effect.board);
        break;

      case 'open-panel':
        options.onOpenPanel(effect.owner);
        break;

      case 'toggle-panel':
        togglePanel(effect.partId);
        break;

      case 'close-catalog':
        options.onCloseCatalog();
        break;

      case 'save-edit-bar-pos':
        settingsStore.write(editBarPosition, effect.fraction);
        break;
    }
  };

  // Closes open swatch panels on outside press.
  createEventListener(
    window,
    'pointerdown',
    (event) => {
      const target = event.target instanceof Element ? event.target : undefined;
      const part = target?.closest<HTMLElement>('[data-part]')?.dataset.part;
      if (options.openPanel() && !target?.closest('[data-owned]') && !(part && chain().has(part))) {
        if (!options.editing() || !target?.closest('[data-keeps-panel]')) {
          options.onOpenPanel(undefined);
        }
      }
    },
    { capture: true }
  );

  /** Whether `event` belongs to a long press, Edit bar drag or drag under way; the rest return at once. */
  const followed = (event: PointerEvent) => press || editBarDrag || untrack(drag)?.pointer === event.pointerId;
  const pointAt = (event: MouseEvent): Point => ({ x: event.clientX, y: event.clientY });

  for (const type of ['pointermove', 'pointerup'] as const) {
    createEventListener(
      window,
      type,
      (event) => {
        if (followed(event)) {
          dispatch({
            type: type === 'pointermove' ? 'pointer-move' : 'pointer-up',
            pointer: event.pointerId,
            point: pointAt(event)
          });
        }
      },
      { capture: true }
    );
  }

  createEventListener(
    window,
    'pointercancel',
    (event) => {
      if (followed(event)) {
        dispatch({ type: 'pointer-cancel', pointer: event.pointerId });
      }
    },
    { capture: true }
  );

  createEventListener(
    window,
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || (!untrack(drag) && !editBarDrag)) {
        return;
      }

      if (dispatch({ type: 'escape' }).handled) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    { capture: true }
  );

  /** Toggles the swatch folder chain with its ancestor folders. */
  function togglePanel(id: string) {
    if (!chain().has(id)) {
      options.onOpenPanel(id);
      return;
    }

    options.onOpenPanel(findPart(options.board.board(), id)?.panel.owner);
  }

  /** Dispatches a press `event`, keeping the browser's default away from presses that start something. */
  function dispatchPress(event: PointerEvent, input: BoardInteractionEvent) {
    if (dispatch(input).handled) {
      event.preventDefault();
    }
  }

  /** The pressed element's page rect, where a lifted part is held from. */
  const pressedRect = (event: PointerEvent): Rect => {
    const { left, top, width, height } = (event.currentTarget as Element).getBoundingClientRect();
    return { left, top, width, height };
  };

  function startNewPart(event: PointerEvent, kind: string, spawnAt?: Point, span?: Span, literal?: boolean) {
    const lift = {
      pointer: event.pointerId,
      point: pointAt(event),
      kind,
      span,
      spawnAt,
      elementRect: pressedRect(event),
      literal
    };
    dispatchPress(event, { type: 'start-new-part', ...lift });
  }

  /**
   * Finds room for a new plate `margin` px from other panels and the safe area. Keyboard placement keeps master's 16 px;
   * the debug spawn passes {@link joinClearance} so its synthesized drag misses nearby panels' join targets.
   */
  function freePanelSpot(span: Span, margin = 16) {
    return freeSpot(grid.pitch(), options.board.latest(), view(), span, margin, partStretch);
  }

  /** Clearance around a spawned plate that keeps a drag onto it outside nearby panels' join targets. */
  function joinClearance() {
    return Math.max(16, Math.ceil(grid.pitch() / 2) + panelPadding + 2);
  }

  /** Puts away the given parts and their owned panels, retaining only surviving selections and open folders. */
  function putAwayParts(ids: ReadonlySet<string>) {
    const next = putAwaySelectedBoard(options.board.latest(), ids);
    const open = options.openPanel();
    options.board.set(next);
    setSelected(new Set([...untrack(selected)].filter((id) => findPart(next, id))));

    if (open !== undefined && !findPart(next, open)) {
      options.onOpenPanel(undefined);
    }
  }

  function keepSelected() {
    const block = selectionBlock(untrack(visible), untrack(selected), grid.pitch());
    if (!block) {
      return;
    }

    const board = options.board.latest();
    const currentSelected = untrack(selected);
    const host = board.panels.find(
      (panel) =>
        panel.parts.length > 0 &&
        panel.parts.every((part) => currentSelected.has(part.id)) &&
        block.parts.every((part) => panel.parts.some((other) => other.id === part.id))
    );
    const panelToKeep: Panel = { ...host, id: 'kept', at: { x: 0, y: 0 }, parts: block.parts };
    const saveNew = () => {
      const label = (kind: string) => kindLabel(kind, options.session.tools.library.presets());
      const name = nameKit(panelToKeep.parts, { label, color: options.session.tools.current().color });
      return options.kits.save(board, panelToKeep, options.kits.uniqueName(name));
    };
    const kit = options.kits.findSame(panelToKeep.parts, panelToKeep.floating) ?? saveNew();
    clearTimeout(flashTimer);
    setFlashKit(kit?.id);
    flashTimer = setTimeout(() => setFlashKit(undefined), flashTime);
  }

  const panelDrag = () => {
    const current = drag();
    return current?.type === 'panel' ? current : undefined;
  };
  const band = () => activeBandRect(drag());
  const boardSelectionRect = () => (lifted() ? undefined : selectionRect(visible(), selection(), grid.pitch()));
  const dockAction = () => dockActionForPanel(options.board.board(), wholeSelected(), view(), grid.pitch(), partStretch);
  const canChooseLooks = () => {
    const found = sizable();
    return found !== undefined && !found.part[partData]?.invalid && partLooks(found.part.kind) !== undefined;
  };
  const isCarried = (id: string) => isPartCarried(drag(), id);

  return {
    /** Ref for the board layer, whose page position `view` reads. */
    setLayer,
    /** Ref for the discard capsule, over which a drop puts parts away. */
    setDiscardZone,
    /** Ref for the floating Edit bar, whose measured size keeps it inside the view. */
    setEditBar,
    /** The active drag of a part, panel, resize handle or selection band. */
    drag,
    /** The active part drag, if a part or block is lifted. */
    lifted,
    /** The active panel drag, if a panel is moved. */
    panelDrag,
    /** The panels shown with the active drag's preview, where they show. */
    visible,
    /** The board area panels leave free, which the selection bar keeps to. */
    boardSafeArea,
    /** The kinds of the parts on the board, which the catalog marks. */
    onBoardKinds: createMemo(
      () => new Set(options.board.board().panels.flatMap((panel) => panel.parts.map((part) => currentKind(part.kind))))
    ),
    /** The selection band in view pixels while one is dragged. */
    band,
    /** The selected parts, including those a dragged band touches. */
    selection,
    /** The one selected part and its panel, which shows resize handles, while nothing is dragged. */
    sizable,
    /** The `data-joins` value of the sizable part, for the rounded corners it shares with its neighbours. */
    sizableJoins: () => {
      const found = sizable();
      return found && joinsAttribute(partJoins(found.panel.parts, partGroup).get(found.part.id));
    },
    /** The outline around the selection in view pixels, hidden while a part is lifted. */
    boardSelectionRect,
    /** The swatches whose panels are open: the open one and the folders it lies in. */
    chain,
    /** The panel a drag waits to merge into. */
    joinHoverId: () => joinHoverTarget(drag()),
    /** The carried part ids, newline-joined, changing only when a carry starts or ends. */
    carriedIds: createMemo(() => carriedPartIds(drag())),
    /** Whether the edit-mode hint was learned on this device. */
    hinted,
    /** The open spawn menu. */
    spawn,
    /** The Edit bar's position in overlay pixels while editing. */
    editBarPos,
    /** The Edit bar's rect in board-local pixels while visible, so `SelectionBar` avoids overlapping it. */
    editBarRect: (): Rect | undefined => {
      const pos = editBarPos();
      if (!pos || !options.editing() || options.catalog() !== undefined) {
        return undefined;
      }

      return editBarViewRect(pos, editBarSize(), overlay(), view());
    },
    /** The kit lit for a moment after the selection was kept as, or matched, it. */
    flashKit,
    /** Whether the selection bar offers to dock or undock the wholly selected panel. */
    dockAction,
    /** Whether the sizable part has looks to choose from. */
    canChooseLooks,
    /** The view's size and where the board lies on the page. */
    view,
    /** Where the overlay layer holding the ghost, Edit bar and menus starts on the page. */
    overlay,
    /** Whether part `id` is carried and shows only as its landing slot. */
    isCarried,
    /** Whether a drop at page `point` would land on the discard capsule. */
    isPointOverDiscard: (point: Point) =>
      isOverDiscard(point, drag(), options.editing(), options.catalog() !== undefined, discardRect()),
    /** Opens or closes swatch `id`'s panel with the folders it lies in. */
    togglePanel,
    /** Press on the bare drawing: a band, a selection carry, or a long press for the spawn menu. */
    pressBoard: (event: PointerEvent) =>
      dispatchPress(event, {
        type: 'press-board',
        pointer: event.pointerId,
        button: event.button,
        point: pointAt(event)
      }),
    /** Press on a panel's free cells while editing: moves the panel, or waits for the spawn menu. */
    pressPanelRim: (event: PointerEvent, panel: Panel, origin: Point) => {
      if (options.editing() && event.target === event.currentTarget) {
        const rim = { pointer: event.pointerId, button: event.button, point: pointAt(event), panel, origin };
        dispatchPress(event, { type: 'press-panel-rim', ...rim });
      }
    },
    /** Press on a floating panel's grip, which moves it in or out of edit mode. */
    startFloatingPanelDrag: (event: PointerEvent, panel: Panel, origin: Point) =>
      dispatchPress(event, {
        type: 'start-panel-drag',
        pointer: event.pointerId,
        point: pointAt(event),
        panel,
        origin
      }),
    /** Press on a part while editing: lifts it, its plate, or the selection it belongs to. */
    pressPart: (event: PointerEvent, panel: Panel, part: Part, origin: Point) => {
      if (options.editing()) {
        const at = { pointer: event.pointerId, point: pointAt(event), panel, part, origin };
        dispatchPress(event, { type: 'press-part', ...at, elementRect: pressedRect(event) });
      }
    },
    /** Selects a part while editing (and toggles its swatch folder, if any), matching a pointer tap. */
    selectPart: (partId: string) => {
      return dispatch({ type: 'select-part', partId }).handled;
    },
    /** Press on the sizable part's corner handle. */
    startResize: (event: PointerEvent, panel: string, id: string, span: Span) => {
      event.stopPropagation();
      dispatchPress(event, { type: 'start-resize', pointer: event.pointerId, point: pointAt(event), panel, id, span });
    },
    /** Lifts a new part of `kind` from a catalog tile, or from the spawn menu opened at `spawnAt`. */
    startNewPart: (event: PointerEvent, kind: string, spawnAt?: Point) => startNewPart(event, kind, spawnAt),
    /** Lifts a copy of `kit` from the catalog, or from the spawn menu opened at `spawnAt`. */
    startKitDrag: (event: PointerEvent, kit: Kit, spawnAt?: Point) => {
      const lift = { pointer: event.pointerId, point: pointAt(event), kit, spawnAt, elementRect: pressedRect(event) };
      dispatchPress(event, { type: 'start-kit-drag', ...lift });
    },
    /** `BoardControls.lift`: lifts a new part of `kind` and `span` (one cell by default) from another surface. */
    liftExternalPart: (event: PointerEvent, kind: string, span: Span = { columns: 1, rows: 1 }) =>
      startNewPart(event, kind, undefined, span, true),
    /** `BoardControls.place`: puts a new part on a plate of its own where it covers no other panel. */
    placeExternalPart: (kind: string, span: Span = { columns: 1, rows: 1 }) => {
      const board = options.board.latest();
      options.board.set(
        putPanel(board, {
          id: newId('panel'),
          at: freePanelSpot(span),
          parts: [{ id: newId('part'), kind, cell: { column: 0, row: 0 }, span }]
        })
      );
    },
    /** Opens the spawn menu at a right click, or at a touch's long press when the browser reports it first. */
    openSpawnFromMenuKey: (event: MouseEvent) => {
      event.preventDefault();
      dispatch({ type: 'open-spawn-menu', point: pointAt(event) });
    },
    /** Closes the spawn menu. */
    closeSpawnMenu: () => {
      dispatch({ type: 'close-spawn-menu' });
    },
    /** Press on the Edit bar's grip, which drags the bar. */
    dragEditBar: (event: PointerEvent) => {
      if (event.button !== 0 || !untrack(editBarPos)) {
        return;
      }

      event.stopPropagation();
      event.preventDefault();
      try {
        (event.currentTarget as Element).setPointerCapture(event.pointerId);
      } catch {
        // Unsupported in jsdom; window listeners still follow the pointer.
      }

      dispatch({ type: 'start-edit-bar-drag', pointer: event.pointerId, button: event.button, point: pointAt(event) });
    },
    /** Takes the selected parts off the board. */
    putAwaySelected: () => putAwayParts(untrack(selected)),
    /** Copies the selection beside itself and selects the copy. */
    duplicateSelected: () => {
      const block = selectionBlock(untrack(visible), untrack(selected), grid.pitch());
      if (block) {
        const next = duplicateSelectedBoard(options.board.latest(), block, view(), grid.pitch());
        options.board.set(next.board);
        setSelected(next.selectedIds);
      }
    },
    /** Keeps the selection as a kit, or lights the kit it already matches. */
    keepSelected,
    /** Docks or undocks the wholly selected panel. */
    toggleDockSelected: () => {
      const host = wholeSelected();
      if (host) {
        dispatch({ type: 'toggle-dock', panelId: host.id });
      }
    },
    /** Dev-only live board inspection accessors and reducer dispatch; omitted in production builds. */
    ...(paintDebugEnabled
      ? {
          debug: {
            editing: options.editing,
            grid,
            /** Room for a spawned plate, clear of nearby panels' join targets. */
            freePanelSpot: (span: Span) => freePanelSpot(span, joinClearance()),
            putAwayParts,
            shown,
            visible,
            view,
            overlay,
            selection,
            boardSelectionRect,
            sizable,
            spawn,
            editBarPos,
            editBarSize,
            boardSafeArea,
            drag,
            isBusy: () => untrack(drag) !== undefined || press !== undefined || editBarDrag !== undefined,
            isCarried,
            canChooseLooks,
            dockAction,
            flashKit,
            band,
            layer,
            editBar,
            discardZone,
            dispatch,
            setSelected
          }
        }
      : {})
  };
}

/** The part registry's metadata as the reducer reads it: docked stretch, default spans and swatch panels. */
const partPolicy: PartPolicy = {
  stretch: partStretch,
  defaultSpan: partDefaultSpan,
  ownedDefaults: (kind) => partDefinition(kind)?.owned
};

/**
 * An object whose properties run their getters on first read and keep the value, so one transition makes each layout
 * read at most once and skips those it does not need.
 */
function lazily<T extends object>(getters: { [Key in keyof T]-?: () => T[Key] }): T {
  const object = {} as T;
  for (const key of Object.keys(getters) as (keyof T)[]) {
    Object.defineProperty(object, key, {
      configurable: true,
      enumerable: true,
      get: () => {
        const value = getters[key]();
        Object.defineProperty(object, key, { value, enumerable: true });
        return value;
      }
    });
  }

  return object;
}

/** Whether the edit mode's hint was learned on this device. */
const editHintSeen = textSetting(
  settingsKeys.workspace.editHintSeen,
  false,
  (raw) => raw === '1',
  (seen) => (seen ? '1' : '0')
);

/**
 * Where the user last left the Edit bar, as fractions of the view. When the bar comes back, it shifts into the view
 * if it no longer fits. Absent until the bar is first moved.
 */
const editBarPosition = jsonSetting<Point | undefined>(settingsKeys.workspace.editBar, undefined, (stored) => {
  if (stored && typeof stored === 'object' && 'x' in stored && 'y' in stored) {
    const { x, y } = stored;
    if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) {
      return { x, y };
    }
  }

  return undefined;
});

/** Milliseconds a kit just kept, or matched, stays lit. */
const flashTime = 1400;

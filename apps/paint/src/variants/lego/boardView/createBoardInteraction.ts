import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import type { PaintSession } from '../../../features/session';
import { jsonSetting, settingsKeys, settingsStore, textSetting } from '../../../shared/settings/settingsStore';
import {
  findPart,
  freeSpot,
  newId,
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
import {
  currentKind,
  kindLabel,
  partDefaultSpan,
  partDefinition,
  partGroup,
  partLooks,
  partStretch
} from '../parts';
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
  pinnedOrigins,
  reduceBoardInteraction,
  shownBoard,
  type BoardInteractionContext,
  type BoardInteractionEffect,
  type BoardInteractionEvent,
  type BoardInteractionResult,
  type BoardInteractionState,
  type Drag,
  type EditBarDrag,
  type LongPressState,
  type PartPolicy,
  type PendingDwell,
  type ShownBoardContext,
  type SpawnState
} from './boardInteraction';

/** Reactive inputs for `createBoardInteraction`, reading live props via accessors. */
export type BoardInteractionOptions = {
  board: BoardStore;
  workspaces: () => WorkspaceControls | undefined;
  kits: ReturnType<typeof createKits>;
  session: Pick<PaintSession, 'size' | 'library' | 'brush'>;
  editing: () => boolean;
  catalog: () => CatalogTarget | undefined;
  openPanel: () => string | undefined;
  onOpenPanel: (owner: string | undefined) => void;
  onCloseCatalog: () => void;
};

/**
 * Reactive controller that connects the pure `boardInteraction` state machine to Solid signals, window listeners,
 * timers, and persisted board UI preferences. Exposes `drag` as a signal so downstream hooks (such as GPU-face
 * invalidation) can observe active drags without polling.
 */
export function createBoardInteraction(options: BoardInteractionOptions) {
  const grid = useGrid();
  const [layer, setLayer] = createSignal<HTMLElement>();
  const [discardZone, setDiscardZone] = createSignal<HTMLElement>();
  const [editBar, setEditBar] = createSignal<HTMLElement>();
  const editBarMeasured = createElementSize(editBar);

  /** Active drag state; automatically dropped when switching workspaces because the origin board is no longer shown. */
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
  const [hinted, setHinted] = createSignal(settingsStore.read(editHintSeen));
  createEffect(
    () => !hinted() && selected().size > 0,
    (learned) => {
      if (learned) {
        setHinted(true);
        settingsStore.write(editHintSeen, true);
      }
    }
  );

  /** Open spawn menu anchor and held pointer id; cleared when leaving edit mode or switching workspaces. */
  const [spawn, setSpawn] = createSignal<SpawnState | undefined>(() => {
    void options.editing();
    void options.workspaces()?.active();
    return undefined;
  });

  /** The view's size, always 1:1 with the drawing, and where the board lies on the page. */
  const view = (): BoardViewMetrics => {
    const { width, height } = options.session.size();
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

  const initialEditBarSpot = (): Point =>
    computeInitialEditBarSpot(
      grid.pitch(),
      options.board.latest(),
      view(),
      editBarSize(),
      settingsStore.read(editBarPosition),
      grid.minimumSpan,
      partStretch
    );

  /** Position of the floating Edit bar in overlay pixels while editing. */
  const [editBarPos, setEditBarPos] = createSignal<Point | undefined>(() =>
    options.editing() ? untrack(initialEditBarSpot) : undefined
  );

  /** The Edit bar's rect in board-local pixels while visible, so `SelectionBar` avoids overlapping it. */
  const editBarRect = (): Rect | undefined => {
    const pos = editBarPos();
    if (!pos || !options.editing() || options.catalog() !== undefined) {
      return undefined;
    }

    return editBarViewRect(pos, editBarSize(), overlay(), view());
  };

  const discardRect = (): Rect | undefined => {
    const rect = discardZone()?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return undefined;
    }

    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  };

  const shownContext = (): ShownBoardContext => ({
    editing: options.editing(),
    catalogOpen: options.catalog() !== undefined,
    openPanel: options.openPanel(),
    view: view(),
    pitch: grid.pitch(),
    discardRect: discardRect(),
    policy: partPolicy
  });

  const shown = createMemo(() => {
    const current = drag();
    if (!current) {
      return options.board.board();
    }

    return shownBoard(options.board.board(), current, shownContext());
  });

  const visible = createMemo(() =>
    visiblePanels(grid.pitch(), shown(), options.openPanel(), options.editing(), view(), pinnedOrigins(drag()), partStretch)
  );

  const boardSafeArea = createMemo(() => safeArea(grid.pitch(), shown(), view(), options.editing(), partStretch));

  const onBoardKinds = createMemo(
    () => new Set(options.board.board().panels.flatMap((panel) => panel.parts.map((part) => currentKind(part.kind))))
  );

  const lifted = () => {
    const current = drag();
    return current?.type === 'part' ? current : undefined;
  };

  const panelDrag = () => {
    const current = drag();
    return current?.type === 'panel' ? current : undefined;
  };

  const band = () => activeBandRect(drag());

  const selection = createMemo<ReadonlySet<string>>(() =>
    activeSelection(selected(), drag(), visible(), grid.pitch())
  );

  const sizable = () => {
    const ids = selection();
    if (!options.editing() || band() || lifted() || ids.size !== 1) {
      return undefined;
    }

    return findPart(shown(), [...ids][0]!);
  };

  const sizableJoins = () => {
    const found = sizable();
    return found && joinsAttribute(partJoins(found.panel.parts, partGroup).get(found.part.id));
  };

  const boardSelectionRect = () => {
    if (lifted()) {
      return undefined;
    }

    return selectionRect(visible(), selection(), grid.pitch());
  };

  const chain = () => openChain(options.board.board(), options.openPanel());
  const joinHoverId = () => joinHoverTarget(drag());
  const carriedIds = createMemo(() => carriedPartIds(drag()));
  const wholeSelected = () => selectedWholePanel(options.board.board(), selection());
  const dockAction = () => dockActionForPanel(options.board.board(), wholeSelected(), view(), grid.pitch(), partStretch);
  const canChooseLooks = () => {
    const found = sizable();
    return found !== undefined && !found.part[partData]?.invalid && partLooks(found.part.kind) !== undefined;
  };

  // Non-reactive timer state owned by the component lifetime.
  let pending: PendingDwell | undefined;
  let dwellTimer: ReturnType<typeof setTimeout> | undefined;
  let press: LongPressState | undefined;
  let longPressTimer: ReturnType<typeof setTimeout> | undefined;
  let editBarDrag: EditBarDrag | undefined;

  const stopDwell = () => {
    clearTimeout(dwellTimer);
    dwellTimer = undefined;
    pending = undefined;
  };

  const stopLongPress = () => {
    clearTimeout(longPressTimer);
    longPressTimer = undefined;
    press = undefined;
  };

  onCleanup(() => {
    stopDwell();
    stopLongPress();
    editBarDrag = undefined;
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

  const snapshotState = (): BoardInteractionState => ({
    drag: untrack(drag),
    pending,
    press,
    selected: untrack(selected),
    spawn: untrack(spawn),
    editBarPos: untrack(editBarPos),
    editBarDrag
  });

  const buildContext = (): BoardInteractionContext => ({
    board: options.board.latest(),
    editing: options.editing(),
    catalogOpen: options.catalog() !== undefined,
    openPanel: options.openPanel(),
    view: view(),
    pitch: grid.pitch(),
    cell: grid.cell(),
    discardRect: discardRect(),
    safeArea: untrack(boardSafeArea),
    editBarSize: editBarSize(),
    minimumSpan: grid.minimumSpan,
    policy: partPolicy
  });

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
      case 'cancel-dwell':
        clearTimeout(dwellTimer);
        dwellTimer = undefined;
        break;
      case 'schedule-dwell':
        clearTimeout(dwellTimer);
        dwellTimer = setTimeout(() => {
          dwellTimer = undefined;
          dispatch({ type: 'dwell-timeout', key: effect.key });
        }, effect.delayMs);
        break;
      case 'cancel-long-press':
        clearTimeout(longPressTimer);
        longPressTimer = undefined;
        break;
      case 'schedule-long-press':
        clearTimeout(longPressTimer);
        longPressTimer = setTimeout(() => {
          longPressTimer = undefined;
          dispatch({ type: 'long-press-timeout', pointer: effect.pointer });
        }, effect.delayMs);
        break;
    }
  };

  const dispatch = (event: BoardInteractionEvent): BoardInteractionResult => {
    const prev = snapshotState();
    const outcome = reduceBoardInteraction(prev, event, buildContext());
    const next = outcome.state;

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

  // Close open swatch panels on outside press.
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

  // Follow active pointer moves with a zero-work idle fast path so canvas strokes stay quiet.
  createEventListener(
    window,
    'pointermove',
    (event) => {
      const current = untrack(drag);
      if (!press && !editBarDrag && (!current || event.pointerId !== current.pointer)) {
        return;
      }

      dispatch({
        type: 'pointer-move',
        pointer: event.pointerId,
        point: { x: event.clientX, y: event.clientY }
      });
    },
    { capture: true }
  );

  createEventListener(
    window,
    'pointerup',
    (event) => {
      const current = untrack(drag);
      if (!press && !editBarDrag && (!current || event.pointerId !== current.pointer)) {
        return;
      }

      dispatch({
        type: 'pointer-up',
        pointer: event.pointerId,
        point: { x: event.clientX, y: event.clientY }
      });
    },
    { capture: true }
  );

  createEventListener(
    window,
    'pointercancel',
    (event) => {
      const current = untrack(drag);
      if (!press && !editBarDrag && (!current || event.pointerId !== current.pointer)) {
        return;
      }

      dispatch({ type: 'pointer-cancel', pointer: event.pointerId });
    },
    { capture: true }
  );

  // Escape mid-drag cancels the active drag or Edit bar drag and restores the original board.
  createEventListener(
    window,
    'keydown',
    (event) => {
      if (event.key !== 'Escape') {
        return;
      }

      if (!untrack(drag) && !editBarDrag) {
        return;
      }

      const outcome = dispatch({ type: 'escape' });
      if (outcome.handled) {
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

  function pressBoard(event: PointerEvent) {
    const outcome = dispatch({
      type: 'press-board',
      pointer: event.pointerId,
      button: event.button,
      point: { x: event.clientX, y: event.clientY }
    });
    if (outcome.handled) {
      event.preventDefault();
    }
  }

  function pressPanelRim(event: PointerEvent, panel: Panel, origin: Point) {
    if (!options.editing() || event.target !== event.currentTarget) {
      return;
    }

    const outcome = dispatch({
      type: 'press-panel-rim',
      pointer: event.pointerId,
      button: event.button,
      point: { x: event.clientX, y: event.clientY },
      panel,
      origin
    });
    if (outcome.handled) {
      event.preventDefault();
    }
  }

  function startFloatingPanelDrag(event: PointerEvent, panel: Panel, origin: Point) {
    const outcome = dispatch({
      type: 'start-panel-drag',
      pointer: event.pointerId,
      point: { x: event.clientX, y: event.clientY },
      panel,
      origin
    });
    if (outcome.handled) {
      event.preventDefault();
    }
  }

  function pressPart(event: PointerEvent, panel: Panel, part: Part, origin: Point) {
    if (!options.editing()) {
      return;
    }

    const rect = (event.currentTarget as Element).getBoundingClientRect();
    const outcome = dispatch({
      type: 'press-part',
      pointer: event.pointerId,
      point: { x: event.clientX, y: event.clientY },
      panel,
      part,
      origin,
      elementRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
    });
    if (outcome.handled) {
      event.preventDefault();
    }
  }

  function startResize(event: PointerEvent, panel: string, id: string, span: Span) {
    event.stopPropagation();
    const outcome = dispatch({
      type: 'start-resize',
      pointer: event.pointerId,
      point: { x: event.clientX, y: event.clientY },
      panel,
      id,
      span
    });
    if (outcome.handled) {
      event.preventDefault();
    }
  }

  function startNewPart(event: PointerEvent, kind: string, spawnAt?: Point) {
    const rect = (event.currentTarget as Element).getBoundingClientRect();
    const outcome = dispatch({
      type: 'start-new-part',
      pointer: event.pointerId,
      point: { x: event.clientX, y: event.clientY },
      kind,
      elementRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      spawnAt
    });
    if (outcome.handled) {
      event.preventDefault();
    }
  }

  function startKitDrag(event: PointerEvent, kit: Kit, spawnAt?: Point) {
    const rect = (event.currentTarget as Element).getBoundingClientRect();
    const outcome = dispatch({
      type: 'start-kit-drag',
      pointer: event.pointerId,
      point: { x: event.clientX, y: event.clientY },
      kit,
      elementRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      spawnAt
    });
    if (outcome.handled) {
      event.preventDefault();
    }
  }

  function liftExternalPart(event: PointerEvent, kind: string, span?: Span) {
    const rect = (event.currentTarget as Element).getBoundingClientRect();
    const outcome = dispatch({
      type: 'start-part-drag',
      pointer: event.pointerId,
      point: { x: event.clientX, y: event.clientY },
      part: { id: newId('part'), kind, span: span ?? { columns: 1, rows: 1 } },
      elementRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      fromBox: true
    });
    if (outcome.handled) {
      event.preventDefault();
    }
  }

  function placeExternalPart(kind: string, span: Span = { columns: 1, rows: 1 }) {
    const board = options.board.latest();
    options.board.set(
      putPanel(board, {
        id: newId('panel'),
        at: freeSpot(grid.pitch(), board, view(), span, 16, partStretch),
        parts: [{ id: newId('part'), kind, cell: { column: 0, row: 0 }, span }]
      })
    );
  }

  function openSpawnFromMenuKey(event: MouseEvent) {
    event.preventDefault();
    dispatch({ type: 'open-spawn-menu', point: { x: event.clientX, y: event.clientY } });
  }

  function closeSpawnMenu() {
    dispatch({ type: 'close-spawn-menu' });
  }

  function dragEditBar(event: PointerEvent) {
    if (event.button !== 0 || !untrack(editBarPos)) {
      return;
    }

    event.stopPropagation();
    event.preventDefault();
    const element = event.currentTarget as Element;
    try {
      element.setPointerCapture(event.pointerId);
    } catch {
      // Unsupported in jsdom; window listeners still follow the pointer.
    }

    dispatch({
      type: 'start-edit-bar-drag',
      pointer: event.pointerId,
      button: event.button,
      point: { x: event.clientX, y: event.clientY }
    });
  }

  function putAwaySelected() {
    options.board.set(putAwaySelectedBoard(options.board.latest(), untrack(selected)));
    setSelected(new Set<string>());
  }

  function duplicateSelected() {
    const board = options.board.latest();
    const block = selectionBlock(untrack(visible), untrack(selected), grid.pitch());
    if (!block) {
      return;
    }

    const next = duplicateSelectedBoard(board, block, view(), grid.pitch());
    options.board.set(next.board);
    setSelected(next.selectedIds);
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
    const label = (kind: string) => kindLabel(kind, options.session.library.presets());
    const name = options.kits.uniqueName(nameKit(panelToKeep.parts, { label, color: options.session.brush().color }));
    const kit = options.kits.findSame(panelToKeep.parts, panelToKeep.floating) ?? options.kits.save(board, panelToKeep, name);
    clearTimeout(flashTimer);
    setFlashKit(kit?.id);
    flashTimer = setTimeout(() => setFlashKit(undefined), flashTime);
  }

  function toggleDockSelected() {
    const host = wholeSelected();
    if (host) {
      dispatch({ type: 'toggle-dock', panelId: host.id });
    }
  }

  const isPointOverDiscard = (point: Point) =>
    isOverDiscard(point, drag(), options.editing(), options.catalog() !== undefined, discardRect());

  const isCarried = (id: string) => isPartCarried(drag(), id);

  return {
    setLayer,
    setDiscardZone,
    setEditBar,
    drag,
    lifted,
    panelDrag,
    shown,
    visible,
    boardSafeArea,
    onBoardKinds,
    band,
    selection,
    sizable,
    sizableJoins,
    boardSelectionRect,
    chain,
    joinHoverId,
    carriedIds,
    hinted,
    spawn,
    editBarPos,
    editBarRect,
    flashKit,
    dockAction,
    canChooseLooks,
    view,
    overlay,
    isCarried,
    isPointOverDiscard,
    togglePanel,
    pressBoard,
    pressPanelRim,
    startFloatingPanelDrag,
    pressPart,
    startResize,
    startNewPart,
    startKitDrag,
    liftExternalPart,
    placeExternalPart,
    openSpawnFromMenuKey,
    closeSpawnMenu,
    dragEditBar,
    putAwaySelected,
    duplicateSelected,
    keepSelected,
    toggleDockSelected
  };
}

const partPolicy: PartPolicy = {
  stretch: partStretch,
  defaultSpan: partDefaultSpan,
  ownedDefaults: (kind) => partDefinition(kind)?.owned
};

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

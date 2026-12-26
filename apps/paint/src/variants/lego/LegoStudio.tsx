import { worldToScreen } from '@app-game/paint-core/camera';
import { documentOperations } from '@app-game/paint-core/operations/document';
import { paintDebugEnabled } from '@app-game/paint-core/paintDebugEnabled';
import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, Match, onCleanup, Show, Switch, untrack, useContext } from 'solid-js';
import { AbrViewerDialog } from '../../features/abr';
import { BrushStudioDialog } from '../../features/brush';
import { isViewMeasured } from '../../features/camera';
import type { BrushPreset } from '../../features/brush-library';
import { createSideButtonMenu } from '../../features/canvas';
import { PaintDebugHost } from '../../features/debug';
import { FillPanel } from '../../features/fill';
import { GradientPanel } from '../../features/gradient';
import { isPicture, PictureBar } from '../../features/pictures';
import { path } from '../../features/properties';
import { SelectionActions } from '../../features/selection';
import {
  createPaintSession,
  PaintEditor,
  PaintStage,
  SessionNotices,
  StageGuides,
  StageOverlays
} from '../../features/session';
import { NoticeBar } from '../../shared/ui/FloatingBar';
import { menuPopoverOpen } from '../../shared/ui/menuPopoverOpen';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import { besideRect, clamp, findPart, type Board, type Rect, type Span } from './board';
import { BoardView, type BoardControls } from './BoardView';
import { BrushPanel } from './BrushPanel';
import { BrushStepper, brushStepperWidth } from './BrushStepper';
import type { InitialGrid } from './createBoard';
import { installLegoDebugSurface } from './debug/legoDebug';
import {
  createSemanticTree,
  registerSemanticNode,
  semanticOverlayId,
  SemanticTreeContext,
  type SemanticTree
} from './debug/semanticTree';
import { FileApplicationControls, type FileCommandSet } from './FileMenu';
import { legoKeymap } from './legoKeymap';
import { createFaceBoard, FaceBoardContext } from './GpuFace';
import { cellGap, createGrid, GridContext, plateRadius, referenceCell } from './grid';
import { createKits } from './kits';
import { clearColumn, safeArea } from './layout';
import { coversDrawing, initialLegoUi, openLegoModal, reduceLegoUi, type LegoModalName, type LegoUi, type LegoUiEvent } from './legoUiState';
import { createLegoServices, LegoServicesContext } from './LegoServices';
import styles from './LegoStudio.module.css';
import { LookChooser } from './LookChooser';
import { chooseLook } from './looks';
import { createLegoOptions, deviceCell } from './options';
import { PartFrame } from './PartFrame';
import { catalogName } from './PartsTray';
import { PenMenuAnchor } from './PenMenuAnchor';
import { withoutPenMenu } from './penMenu';
import { currentKind, kindLabel, partDefaultSpan, partDefinition, partStretch } from './parts';
import { brushSettingKind, brushSettingPath } from './parts/brushChannels';
import type { Popup } from './parts/definition';
import { penPressureKind, pressureCurveSpan } from './parts/pressureCurve';
import { namedSliderSpan } from './parts/values';
import { RegionBoundary } from './RegionBoundary';
import { StudioSettingRow } from './StudioSettingRow';
import { resolveLegoTheme } from './theme';
import { createWorkspaces, type WorkspaceControls } from './workspaces';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import { pinHintSeen, settingsStore, zenHintSeen } from '../../shared/settings/settingsStore';

/**
 * The Paint interface, a UI built like printed LEGO tiles: panels lie freely on the drawing at 1:1 scale, each a plate
 * of studs, and parts sit on the studs in any whole number of cells. A part shows more the larger it is, like an
 * Android widget: a brush is a stroke sample, then gets its name, then a large sample; a value is a knob that opens a
 * slider, then a slider itself. Parts never overlap; placing or growing one pushes the others aside, and that is how
 * a panel grows. Only popups float over them. A part with several looks, such as a color picker or a value, takes
 * the one chosen for its size. A color swatch opens a panel of its own, built like any other; panels can be kept as
 * kits and placed again.
 *
 * Layout editing is entered via File → Edit layout or Menu → Interface → Edit layout; a browser Back with
 * nothing to close opens Menu, whose File section holds the file commands too, so both are at hand on an
 * empty board. The board shown is the active workspace's (`createWorkspaces`): Photoshop-like, Procreate-like or the
 * user's Custom board, switched from Menu → Workspaces or the Workspace part. The drawing stays 1:1
 * throughout; a draggable Edit bar placed on a free spot opens the modal Parts catalog (`PartsTray`) and finishes
 * editing (see `BoardView`). The boards and the active workspace are kept per device; the grid's cell is one for all
 * workspaces.
 *
 * The pen menu (`penMenu.ts`) is one more panel of the board, called to the pen by its side button, the right mouse
 * button or Q. Zen mode (Tab) hides the board and leaves the drawing with the pen menu and one small button that calls
 * it; a Back brings the board back.
 *
 * The "Brush settings" part opens the brush studio over everything, in the board's plates and tiles: each number
 * setting there is its value part itself, and the Pen page the pen pressure curve's part (`StudioSettingRow`); a
 * row's grip lifts a new part of it onto the board, in edit mode or not; the studio gets out of the way while the part
 * is carried and comes back once it lands. Pen pressure lives on the studio's Pen page: the "Pressure calibration"
 * part opens the studio there, and the curve's Measure, on the board or on that page, runs the calibration steps
 * there, drawn on the studio's pad.
 *
 * The "Menu" part and the File menu's Interface open the Menu over everything (`PartsTray`), on the editor's own settings,
 * among them the grid size, which every plate and part follows at once.
 */
export function LegoStudio(
  props: {
    /** Link back to the embedding playground's experiments; omitted on the standalone page. */
    experimentsHref?: string;
    /**
     * The grid's cell edge in CSS pixels while the user has not chosen one: the grid size the user picks in Options,
     * kept on the device, wins over it, and without either the device's default (`deviceCell`) applies. A
     * value that is not a positive number counts as absent.
     */
    cellSize?: number;
    /** Host-owned installation, offline status and build identity in the File menu. */
    applicationControls?: JSX.Element;
  }
) {
  /**
   * The studio's UI state, one value changed only through `send` (see `reduceLegoUi`). Commands read the last state
   * sent at once, so a second event in the same task, such as an Escape right after an open, builds on it.
   */
  const uiStore = createTransactionalStore<{ ui: LegoUi }>({ ui: initialLegoUi }, { shallow: true });
  /** The UI state as published; reactive. */
  const ui = () => uiStore.state.ui;
  /** The UI state as last sent, also within the event that sent it; the published one in tracking scopes. */
  const latestUi = () => uiStore.read((s) => s.ui);
  const editing = createMemo(() => ui().layout === 'editing');
  /** Which section the unified Options & Parts dialog is open on, or `undefined` while closed. */
  const catalog = createMemo(() => openLegoModal(ui(), 'catalog')?.target);
  /** The brush studio while it covers the screen, with its Pen page start and calibration. */
  const studio = createMemo(() => openLegoModal(ui(), 'brushStudio'));
  const abrOpen = createMemo(() => openLegoModal(ui(), 'abrViewer') !== undefined);
  const abrMounted = createMemo(() => ui().abrMounted);
  /** The swatch whose panel is open; see `BoardView`. */
  const openPanel = createMemo(() => ui().openPanel);
  const popup = createMemo(() => ui().popup);
  const [popupElement, setPopupElement] = createSignal<HTMLElement>();
  const popupSize = createElementSize(popupElement);

  const debugHost = paintDebugEnabled && useContext(PaintDebugHost);
  const inheritedSemanticTree = paintDebugEnabled ? useContext(SemanticTreeContext) : null;
  let semanticTree: SemanticTree | null = null;
  if (paintDebugEnabled && debugHost) {
    // Adopt an unclaimed tree provided by a test harness; nested or sibling studios get isolated trees so ids never collide.
    semanticTree =
      inheritedSemanticTree && !claimedSemanticTrees!.has(inheritedSemanticTree)
        ? inheritedSemanticTree
        : createSemanticTree();
    claimedSemanticTrees!.add(semanticTree);
    const ownedTree = semanticTree;
    onCleanup(() => claimedSemanticTrees!.delete(ownedTree));
  }

  let uiElement: HTMLDivElement | undefined;
  const session = createPaintSession({
    debugBridge: debugHost,
    panel: () => {
      const open = popup()?.popup;

      return open?.kind === 'part' ? open.partKind : open?.kind;
    }
  });
  const faceBoard = createFaceBoard(session);
  /** The board's commands, which the studio's rows lift new parts with; set by the board as it is made. */
  const [boardControls, setBoardControls] = createSignal<BoardControls | undefined>(undefined);
  const reportSavingError = (message: string) =>
    session.host.setError((current) => current ?? { kind: 'lego', code: 'storage', message });
  /** The editor's options on this device, read before the first layout. */
  const options = createLegoOptions();
  /** Resolved Quiet UI surface, ink, accent, and translucent cutout palette. */
  const theme = createMemo(() => resolveLegoTheme(options.luminance(), options.accent()));
  /** The cell: the user's choice, else the host's, else the device's default. */
  const grid = createGrid(() => options.cell() ?? validCell(props.cellSize) ?? deviceCell());

  const initialGrid = createMemo<InitialGrid | undefined>((previous) => {
    if (previous) {
      return previous;
    }

    const view = session.host.size();
    return isViewMeasured(view) ? { pitch: grid.pitch(), view, stretch: partStretch } : undefined;
  });
  const workspaces = createWorkspaces(reportSavingError, undefined, initialGrid);
  const board = workspaces.board;

  /**
   * Applies a UI transition and reports whether it changed anything. Every UI event and `__paintLegoDebug.act` comes
   * through here. A change asks the GPU faces for one layout check, which runs on the next frame, once the DOM shows
   * the new state; in DOM face mode it does nothing.
   */
  const send = (event: LegoUiEvent) => {
    const current = uiStore.peek((s) => s.ui);
    const next = reduceLegoUi(current, event);
    if (next === current) {
      return false;
    }

    uiStore.transact((draft) => {
      draft.ui = next;
    });
    faceBoard.invalidate();
    return true;
  };

  // The popup is placed by its measured size, so the faces in it move once it is measured.
  createEffect(() => [popupSize.width, popupSize.height], () => faceBoard.invalidate());

  const zen = createMemo(() => ui().zen);
  /** Zen mode on or off; the first time on this device, a note tells the ways back. */
  function toggleZen() {
    send({ type: 'toggleZen' });
    if (latestUi().zen && !settingsStore.read(zenHintSeen)) {
      settingsStore.write(zenHintSeen, true);
      send({ type: 'showPopup', popup: { popup: { kind: 'note', text: zenHint }, rect: new DOMRect() } });
    }
  }

  /** Whether the user has put a setting on the board from the studio once, which retires the studio's pin hint. */
  const [pinHinted, setPinHinted] = createSignal(readPinHinted());
  const learnPin = () => {
    if (!pinHinted()) {
      setPinHinted(true);
      keepPinHinted();
    }
  };

  /**
   * The workspaces as the lists and the Workspace part see them. A switch first closes the popup and the open swatch
   * panel, which belong to the board being left; edit mode and Menu stay as they are, and the board drops
   * its drag and selection itself (see `BoardView`).
   */
  const workspaceControls: WorkspaceControls = {
    list: workspaces.list,
    active: workspaces.active,
    boardOf: workspaces.boardOf,
    edited: workspaces.edited,
    reset: workspaces.reset,
    penMenu: workspaces.penMenu,
    view: session.host.size,
    stretch: partStretch,
    switchTo(id) {
      send({ type: 'switchWorkspace' });
      workspaces.switchTo(id);
    },
    saveAs(name) {
      send({ type: 'switchWorkspace' });
      return workspaces.saveAs(name);
    },
    rename: workspaces.rename,
    remove(id) {
      send({ type: 'switchWorkspace' });
      workspaces.remove(id);
    },
    restore(id) {
      send({ type: 'switchWorkspace' });
      workspaces.restore(id);
    }
  };

  /** Whether a part of `kind` lies on the board; the pen menu's own parts do not count. */
  const onBoard = (kind: string) =>
    withoutPenMenu(board.board()).panels.some((panel) => panel.parts.some((part) => currentKind(part.kind) === kind));

  /** The brush studio's category used last, which it opens on again: a setting is often tuned more than once. */
  let studioCategory: string | undefined;
  /** The board around the last toggle that took a part away, for the next one to undo it. */
  let tookAway: { kind: string; before: Board; after: Board } | undefined;
  /**
   * Puts a new part of `kind` on the board, or takes the parts of that kind off it. Toggled right back, a part returns
   * to the very place it had.
   */
  const togglePart = (kind: string, span: Span) => {
    const before = board.latest();
    if (onBoard(kind)) {
      boardControls()?.putAway(kind);
      tookAway = { kind, before, after: board.latest() };
    } else if (tookAway?.kind === kind && tookAway.after === before) {
      board.set(tookAway.before);
    } else {
      boardControls()?.place(kind, span);
    }
  };
  const services = createLegoServices(
    session,
    () => {
      if (options.brushPanel()) {
        send({ type: 'toggleBrushPanel', page: 'settings', anchor: controlRect('action:brush-editor') });
      } else {
        send({ type: 'openBrushStudio' });
      }
    },
    (measure) => send({ type: 'openPen', measure }),
    () => send({ type: 'openAbrViewer' }),
    {
      cell: grid.cell,
      setCell: options.setCell,
      luminance: options.luminance,
      setLuminance: options.setLuminance,
      accent: options.accent,
      setAccent: options.setAccent,
      corners: options.corners,
      setCorners: options.setCorners,
      open: () => send({ type: 'openOptions' }),
      openCatalog: (target) => send({ type: 'openCatalog', target }),
      editLayout: () => send({ type: 'enterEdit' }),
      exitEdit: () => send({ type: 'exitEdit' }),
      zen,
      penPoint: () => ui().penMenu,
      toggleZen,
      togglePenMenu: () => sideButton.toggle(),
      workspaces: workspaceControls,
      onBoard,
      placePart: (kind, span) => boardControls()?.place(kind, span ?? partDefaultSpan(kind)),
      togglePart: (kind) => togglePart(kind, partDefaultSpan(kind)),
      brushPanel: { look: options.brushPanel, choose: options.setBrushPanel },
      popupKept: () => popup()?.kept === true,
      popupAtPen: () => popup()?.at !== undefined,
      keepPopup: () => send({ type: 'keepPopup' })
    }
  );
  /** The layer pieces were copied from, for the selection bar, while deleting it leaves something. */
  const cutoutSource = createMemo(() => {
    const id = session.canvas.selection.source();
    const layer = session.document.engine.state().layers.find((layer) => layer.id === id);
    return layer && services.operators.canRun('layer.delete', { id })
      ? { name: layer.name, onDelete: () => void services.operators.dispatch('layer.delete', { id }, { source: 'session' }) }
      : undefined;
  });
  /** The pen menu on the side button, the right mouse button, Q and Zen mode's own button. */
  const sideButton = createSideButtonMenu({
    surface: session.host.stage,
    menu: () => (latestUi().penMenu ? uiElement?.querySelector('[data-pen-menu]') : undefined),
    toggle(at) {
      if (latestUi().layout === 'live') {
        const origin = session.host.stage()?.getBoundingClientRect();
        send({ type: 'togglePenMenu', at: { x: at.x - (origin?.left ?? 0), y: at.y - (origin?.top ?? 0) } });
      }
    }
  });
  /** A setting's part as it leaves the studio: a slider with room for its full name and value. */
  const liftedSpan = (kind: string) => namedSliderSpan(kind, services, grid.minimumSpan) ?? studioPartSpan;
  const kits = createKits(reportSavingError);
  /** Workspace cards in Menu switch through the same operator as the board part. */
  const sheetWorkspaces: WorkspaceControls = {
    ...workspaceControls,
    switchTo(id) {
      void services.operators.dispatch('workspace.switch', { id }, { source: 'menu' });
    }
  };
  /** The file commands of the Menu's File section, dispatched through the session operator registry. */
  const files: FileCommandSet = {
    get ready() {
      return services.document.ready();
    },
    import: (file) =>
      services.operators.dispatch(isPicture(file) ? 'file.openPicture' : 'file.import', { file }, { source: 'menu' }),
    download: () => services.operators.dispatch('file.download', undefined, { source: 'menu' }),
    png: () => services.operators.dispatch('file.exportPng', undefined, { source: 'menu' }),
    psd: () => services.operators.dispatch('file.exportPsd', undefined, { source: 'menu' }),
    get copy() {
      return services.operators.canRun('file.copyPicture')
        ? () => services.operators.dispatch('file.copyPicture', undefined, { source: 'menu' })
        : undefined;
    },
    get share() {
      return services.operators.canRun('file.sharePicture')
        ? () => services.operators.dispatch('file.sharePicture', undefined, { source: 'menu' })
        : undefined;
    },
    place: (file) => services.operators.dispatch('file.placeImage', { file }, { source: 'menu' })
  };

  /** Runs `id` from the picture's bar, or undefined where the device cannot. */
  const pictureCommand = (id: 'file.sharePicture' | 'file.copyPicture') =>
    services.operators.canRun(id)
      ? () => void services.operators.dispatch(id, undefined, { source: 'session' })
      : undefined;

  // A copy shows nothing of its own, whether the menu or the keyboard asked for it.
  services.operators.observe(({ id, outcome }) => {
    if (id === 'file.copyPicture' && outcome.status === 'committed') {
      send({ type: 'showPopup', popup: { popup: { kind: 'note', text: 'Picture copied.' }, rect: new DOMRect() } });
    }
  });

  /** Escape and the Android back gesture close the topmost dialog first, keeping its changes, as Done does. */
  const closePanel = () => send({ type: 'closeTopmost' });

  session.commands.createShortcuts({
    // A Back with nothing to close brings the board back from Zen mode, and else opens Menu, which leads to
    // Edit layout: the way in on an empty board.
    openMenu: () => send(latestUi().zen ? { type: 'toggleZen' } : { type: 'openCatalog', target: 'interface' }),
    closePanel,
    keys: legoKeymap
  });

  /** Whether something lay over the drawing at the latest press that a press on the drawing puts away. */
  let pressCloses = false;
  /** The canvas's `tapCloses`: an armed or Alt pick still takes its color or layer from the tap that closes a menu. */
  const tapCloses = (event: PointerEvent) =>
    pressCloses &&
    !event.altKey &&
    !untrack(() => session.tools.colorPicker.armed() || session.tools.layerPicker.armed());

  // A press anywhere but in the popup or on the control that opened it closes the popup; the press goes on to draw or to
  // press a part. On the drawing only a stroke goes on: a tap just closes (`tapCloses`). A popup kept beside the drawing stays. The opener is exempt because pressing it again asks for the same popup, so it must not close it first.
  createEventListener(
    window,
    'pointerdown',
    (event) => {
      const element = popupElement();
      const inside = (container: Node | undefined) =>
        event.target instanceof Node && !!container?.contains(event.target);
      pressCloses =
        coversDrawing(uiStore.peek((s) => s.ui)) || menuPopoverOpen() ||
        // The panel's card closes its library, as a popup.
        (uiStore.peek((s) => s.ui.brushPanel?.page) === 'library' && untrack(options.brushPanel) === 'card');
      const open = uiStore.peek((s) => s.ui.popup);
      if (open && !open.kept && !inside(element) && !inside(open.opener)) {
        send({ type: 'closePopup' });
      }
    },
    { capture: true }
  );

  // The library lists the user's presets for the board and the catalog.
  void session.tools.library.loadAll();

  /** Keep toolbars and notices clear of the occupied side columns. */
  const canvasArea = createMemo(() =>
    safeArea(grid.pitch(), zen() && !editing() ? { panels: [] } : board.board(), session.host.size(), partStretch)
  );
  const [noticeStack, setNoticeStack] = createSignal<HTMLElement>();
  const notices = createElementSize(noticeStack);
  const actionArea = createMemo(() => {
    const area = canvasArea();
    return { ...area, height: Math.max(0, area.height - (notices.height ?? 0)) };
  });
  const rightInset = () => Math.max(0, session.host.size().width - canvasArea().left - canvasArea().width);

  /** The edge of the hand that does not hold the pen. */
  const freeSide = () => (session.host.palmSettings.settings().hand === 'left' ? 'right' : 'left');
  const note = () => {
    const open = popup()?.popup;
    return open?.kind === 'note' ? open.text : undefined;
  };

  const popupPlace = () => {
    const open = popup();
    if (!open || open.popup.kind === 'note') {
      return undefined;
    }

    // Placed by its measured size inside `safeArea`; it stays hidden until measured.
    const size = session.host.size();
    const box = { width: popupSize.width ?? 0, height: popupSize.height ?? 0 };
    if (!open.at) {
      return besideRect(open.rect, box, size, canvasArea());
    }

    // Kept open, it is there to draw beside, too.
    if (open.popup.kind === 'part' && (open.kept || partDefinition(open.popup.partKind)?.popupAside)) {
      const { x, y } = open.at;
      const kept = { left: x - workedOn / 2, top: y - workedOn / 2, width: workedOn, height: workedOn };
      return besideRect(kept, box, size, canvasArea());
    }

    return {
      x: clamp(open.at.x - box.width / 2, size.width - box.width),
      y: clamp(open.at.y - box.height / 2, size.height - box.height)
    };
  };

  const stepperInset = () => (freeSide() === 'left' ? canvasArea().left : rightInset());
  /** The brush library is kept open, to try brushes on the drawing. */
  const tryingBrushes = createMemo(() => {
    const open = popup();
    if (editing() || !open?.kept || open.popup.kind !== 'part' || open.popup.partKind !== 'action:brushes') {
      return false;
    }

    // A library that lies at the free hand's edge is itself at hand, and would cover the stepper.
    const place = popupPlace();
    const room = freeSide() === 'left' ? (place?.x ?? 0) : session.host.size().width - (place?.x ?? 0) - (popupSize.width ?? 0);
    return room >= stepperInset() + brushStepperWidth;
  });

  if (paintDebugEnabled && semanticTree) {
    installLegoDebugSurface({
      session,
      workspaces,
      grid,
      kits,
      boardControls,
      ui: latestUi,
      closeTopmost: closePanel,
      tree: semanticTree
    });
  }

  /** A number setting's row: its own part as on the board, under a grip that puts it there. */
  const settingRow: NonNullable<Parameters<typeof BrushPanel>[0]['hostRow']> = (setting) => {
    const kind = brushSettingKind(setting.id);
    if (!partDefinition(kind)) {
      return undefined;
    }

    return (
      <StudioSettingRow
        path={brushSettingPath(setting)}
        kind={kind}
        span={studioPartSpan}
        look="slider"
        name={setting.label}
        onBoard={onBoard(kind)}
        onLift={(event) => {
          learnPin();
          boardControls()?.lift(event, kind, liftedSpan(kind));
        }}
        onToggle={() => {
          learnPin();
          togglePart(kind, liftedSpan(kind));
        }}
      />
    );
  };
  /** Where the board shows a control of `kind`, in client pixels. */
  function controlRect(kind: string) {
    const rect = uiElement?.querySelector(`[data-part-kind="${kind}"]`)?.getBoundingClientRect();
    return rect && { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }

  const renderStudio = () => (
    <GridContext value={grid}>
      <FaceBoardContext value={faceBoard}>
        <LegoServicesContext value={services}>
          <PaintEditor
            session={session}
            class={styles.editor}
            style={{
              ...theme().vars,
              '--bar-available-width': `${canvasArea().width}px`,
              '--lego-cell': `${grid.cell()}px`,
              '--lego-gap': `${cellGap}px`,
              '--lego-hit-size': `${referenceCell}px`,
              '--lego-radius': `${plateRadius(grid.cell())}px`,
              ...(options.corners() === 'round'
                ? { '--lego-corner-shape': 'round', '--lego-corner-scale': '1' }
                : {})
            }}
          >
            <PaintStage session={session} input={{ puck: false, tapCloses }} class={styles.workspace}>
              <StageGuides session={session} />
              <StageOverlays session={session} actionArea={actionArea()} />
              <Show
                when={
                  !session.tools.selectionTool() && !session.canvas.transform.active() && !editing() &&
                  session.document.pictures.front()
                }
              >
                {(frame) => (
                  <PictureBar
                    frame={frame()}
                    toScreen={(point) => worldToScreen(point, session.canvas.camera.camera(), session.host.size())}
                    size={actionArea()}
                    onShare={pictureCommand('file.sharePicture')}
                    onCopy={pictureCommand('file.copyPicture')}
                    onSave={() => services.operators.dispatch('file.exportPng', undefined, { source: 'session' })}
                    onClose={() => services.operators.dispatch('file.closePicture', undefined, { source: 'session' })}
                  />
                )}
              </Show>
              <Show when={session.tools.selectionTool() && !session.canvas.transform.active() && !editing()}>
                <SelectionActions
                  outline={session.canvas
                    .boundsCorners(session.canvas.selection.summary().bounds)
                    ?.map((point) => worldToScreen(point, session.canvas.camera.camera(), session.host.size()))}
                  selected={session.canvas.selection.selected() && !session.canvas.selection.drawing()}
                  size={actionArea()}
                  disabled={!session.document.ready() || session.canvas.selection.drawing()}
                  busy={session.canvas.selection.busy()}
                  hasClipboard={session.canvas.selection.hasClipboard()}
                  source={cutoutSource()}
                  onAction={(action) =>
                    void session.commands.operators.dispatch(
                      documentOperations.selectionPixels.id,
                      { action },
                      { source: 'session' }
                    )
                  }
                  onTransform={() => void session.canvas.toggleTransform()}
                  onDeselect={() =>
                    void session.commands.operators.dispatch('selection.deselect', undefined, { source: 'session' })
                  }
                  onSelectAll={() =>
                    void session.commands.operators.dispatch('selection.selectAll', undefined, { source: 'session' })
                  }
                  onInvert={() =>
                    void session.commands.operators.dispatch('selection.invert', undefined, { source: 'session' })
                  }
                  onFeather={(radius) =>
                    void session.commands.operators.dispatch('selection.feather', { radius }, { source: 'session' })
                  }
                  selectionTool={session.canvas.selection.tool()}
                  onSelectionTool={(tool) =>
                    void session.commands.operators.dispatch('selection.setTool', { tool }, { source: 'session' })
                  }
                  mode={session.canvas.selection.mode()}
                  onMode={(mode) =>
                    void session.commands.operators.dispatch('selection.setMode', { mode }, { source: 'session' })
                  }
                  wand={session.canvas.selection.wand()}
                  onWand={(patch) =>
                    void session.commands.operators.dispatch('selection.configureWand', patch, { source: 'session' })
                  }
                  tool={session.tools.selectionTool()!}
                  onTool={(tool) => void session.tools.chooseTool(tool)}
                  onFillSelection={() =>
                    void session.commands.operators.dispatch('selection.fill', undefined, { source: 'session' })
                  }
                  toolOptions={
                    session.tools.selectionTool() === 'fill'
                      ? {
                          label: 'Fill options',
                          render: () => (
                            <FillPanel
                              compact
                              settings={session.tools.fill.settings()}
                              onChange={(patch) =>
                                void session.commands.operators.dispatch('fill.configure', patch, { source: 'session' })
                              }
                            />
                          )
                        }
                      : session.tools.selectionTool() === 'gradient'
                        ? {
                            label: 'Gradient options',
                            render: () => (
                              <GradientPanel
                                compact
                                settings={session.tools.gradient.settings()}
                                colors={{
                                  foreground: session.tools.current().color,
                                  background: session.tools.current().backgroundColor ?? '#ffffff'
                                }}
                                onChange={(patch) =>
                                  void session.commands.operators.dispatch('gradient.configure', patch, {
                                    source: 'session'
                                  })
                                }
                              />
                            )
                          }
                        : undefined
                  }
                />
              </Show>
            </PaintStage>
            <div
              ref={(element) => {
                uiElement = element;
              }}
              class={styles.ui}
            >
                <RegionBoundary
                  name="The board"
                  actions={(retry) => (
                    <button
                      type="button"
                      class={styles.editButton}
                      onClick={() => {
                        send({ type: 'exitEdit' });
                        board.reset();
                        retry();
                      }}
                    >
                      Reset layout
                    </button>
                  )}
                >
                  <FileApplicationControls value={props.applicationControls ? () => props.applicationControls : null}>
                    <BoardView
                      board={board}
                      workspaces={sheetWorkspaces}
                      kits={kits}
                      session={session}
                      editing={editing()}
                      catalog={catalog()}
                      files={files}
                      onOpenCatalog={(target) =>
                        services.operators.dispatch('studio.openCatalog', { target }, { source: 'menu' })
                      }
                      onCloseCatalog={() => send({ type: 'closeCatalog' })}
                      onEnterEdit={() =>
                        services.operators.dispatch('studio.editLayout', undefined, { source: 'menu' })
                      }
                      onExitEdit={() =>
                        services.operators.dispatch('studio.exitEdit', undefined, { source: 'menu' })
                      }
                      openPanel={openPanel()}
                      onOpenPanel={(owner) => send({ type: 'setOpenPanel', owner })}
                      penMenu={ui().penMenu}
                      onClosePenMenu={() => send({ type: 'closePenMenu' })}
                      onEditPenMenu={() => send({ type: 'togglePenMenu', at: { x: 0, y: 0 } })}
                      zen={zen()}
                      onPopup={(anchor, next, control = anchor) => {
                        // Only a part's own control asks for the same popup again; a note's control may do something
                        // else, and a looks popup's anchor is the whole part, which a press starts dragging.
                        const opener = next.kind === 'part' ? control ?? undefined : undefined;
                        const at = anchor.closest('[data-pen-menu]') ? latestUi().penMenu : undefined;
                        if (options.brushPanel() && next.kind === 'part' && next.partKind === 'action:brushes') {
                          const { x, y, width, height } = anchor.getBoundingClientRect();
                          send({
                            type: 'toggleBrushPanel',
                            page: 'library',
                            anchor: at ? { left: at.x, top: at.y, width: 0, height: 0 } : { left: x, top: y, width, height }
                          });
                          return;
                        }

                        send({
                          type: 'showPopup',
                          popup: { popup: next, rect: anchor.getBoundingClientRect(), opener, ...(at && { at }) }
                        });
                      }}
                      ref={setBoardControls}
                    />
                  </FileApplicationControls>
                </RegionBoundary>
                <Show when={tryingBrushes()}>
                  <BrushStepper
                    side={freeSide()}
                    inset={stepperInset()}
                    onStep={(by) => services.operators.dispatch('brush.step', { by }, { source: 'part' })}
                  />
                </Show>
                <Show when={zen() && !editing()}>
                  <PenMenuAnchor
                    side={freeSide()}
                    icon={toolIcon(session.tools.tool())}
                    color={session.tools.current().color}
                    clear={session.tools.brushTools.paintsClear()}
                    open={ui().penMenu !== undefined}
                    onToggle={() => services.operators.dispatch('studio.togglePenMenu', undefined, { source: 'part' })}
                    borrow={session.commands.borrowTool}
                    onHold={() => services.operators.dispatch('color.setClear', { on: true }, { source: 'part' })}
                  />
                </Show>
                {paintDebugEnabled && (
                  <Show when={catalog()}>
                    {(target) => {
                      registerSemanticNode({
                        id: semanticOverlayId('catalog'),
                        nodeKind: 'overlay',
                        role: 'dialog',
                        name: () => catalogName(target()),
                        element: () => queryStudioDialog(uiElement, catalogName(target())),
                        fallbackRect: () => studioViewportFallback(session.host.size(), boardControls()?.debug?.view()),
                        zTier: () => modalZTier(latestUi(), 'catalog'),
                        meta: () => ({
                          overlay: 'catalog',
                          kind: 'modal',
                          target: openLegoModal(latestUi(), 'catalog')?.target ?? target(),
                          away: boardControls()?.carrying() === true
                        }),
                        ready: () => {
                          const dialog = queryStudioDialog(uiElement, catalogName(target()));
                          return Boolean(dialog && dialog.open);
                        },
                        actions: {
                          close: () => send({ type: 'closeCatalog' })
                        }
                      });
                      return null;
                    }}
                  </Show>
                )}
                <RegionBoundary name="The popup" onClose={() => send({ type: 'closePopup' })}>
                  <Show when={popup() && popupPlace()}>
                    {(place) => (
                      <div
                        ref={setPopupElement}
                        class={styles.popup}
                        role={popupRole(popup()?.popup)}
                        aria-label={popupLabel(popup()?.popup, session.tools.library.presets())}
                        data-keeps-panel
                        style={{
                          left: `${place().x}px`,
                          top: `${place().y}px`,
                          visibility: popupSize.width ? undefined : 'hidden'
                        }}
                      >
                        <Switch>
                          <Match when={popup()?.popup.kind === 'looks' && popup()!.popup}>
                            {(open) => {
                              const id = () => (open() as Extract<Popup, { kind: 'looks' }>).id;
                              return (
                                <PartFrame kind="Looks">
                                  <Show when={findPart(board.board(), id())?.part}>
                                    {(part) => (
                                      <LookChooser
                                        part={part()}
                                        onLook={(look) => board.set(chooseLook(board.latest(), id(), part().span, look))}
                                      />
                                    )}
                                  </Show>
                                </PartFrame>
                              );
                            }}
                          </Match>
                          <Match when={popup()?.popup.kind === 'part' && popup()!.popup}>
                            {(open) => (
                              <FileApplicationControls
                                value={props.applicationControls ? () => props.applicationControls : null}
                              >
                                <PartFrame
                                  kind={(open() as Extract<Popup, { kind: 'part' }>).partKind}
                                  popup
                                  onDone={() => send({ type: 'closePopup' })}
                                />
                              </FileApplicationControls>
                            )}
                          </Match>
                        </Switch>
                      </div>
                    )}
                  </Show>
                </RegionBoundary>
                {paintDebugEnabled && (
                  <Show when={popup() ? popupOverlay(popup()?.popup) : undefined} keyed>
                    {(overlayName) => {
                      registerSemanticNode({
                        id: semanticOverlayId(overlayName),
                        nodeKind: 'overlay',
                        get role() {
                          return popupRole(latestUi().popup?.popup);
                        },
                        name: () => popupLabel(latestUi().popup?.popup, session.tools.library.presets()),
                        element: () => popupElement(),
                        fallbackRect: () => {
                          const place = popupPlace();
                          const width = popupSize.width ?? 0;
                          const height = popupSize.height ?? 0;
                          if (!place || width <= 0 || height <= 0) {
                            return null;
                          }

                          const origin = boardControls()?.debug?.overlay() ?? { x: 0, y: 0 };
                          return { left: origin.x + place.x, top: origin.y + place.y, width, height };
                        },
                        zTier: () => latestUi().popup?.popup.kind === 'note' ? 80 : 950,
                        meta: () => popupMeta(overlayName, latestUi().popup?.popup),
                        ready: () => popupElement() !== undefined,
                        actions: {
                          close: () => send({ type: 'closePopup' })
                        }
                      });
                      return null;
                    }}
                  </Show>
                )}
                <Show when={props.experimentsHref}>
                  {(href) => (
                    <a class={styles.editButton} style={{ right: `${12 + rightInset()}px` }} href={href()}>
                      Exit
                    </a>
                  )}
                </Show>
                <Show when={abrMounted()}>
                  <RegionBoundary name="The brush file viewer" onClose={() => send({ type: 'abrViewerFailed' })}>
                    <AbrViewerDialog
                      open={abrOpen()}
                      close={() => send({ type: 'closeAbrViewer' })}
                      mixing={session.tools.current().mixing}
                      onMixingChange={(mixing) =>
                        session.commands.operators.dispatch('brush.update', { mixing }, { source: 'session' })
                      }
                      onUseBrush={session.tools.presets.useBrush}
                    />
                  </RegionBoundary>
                </Show>
                {paintDebugEnabled && (
                  <Show when={abrOpen()}>
                    {(open) => {
                      registerSemanticNode({
                        id: semanticOverlayId('abrViewer'),
                        nodeKind: 'overlay',
                        role: 'dialog',
                        name: () => 'ABR brush editor',
                        element: () => queryStudioDialog(uiElement, 'ABR brush editor'),
                        fallbackRect: () =>
                          centeredModalFallbackRect(studioViewportFallback(session.host.size(), boardControls()?.debug?.view())),
                        zTier: () => modalZTier(latestUi(), 'abrViewer'),
                        meta: () => ({
                          overlay: 'abrViewer',
                          kind: 'modal'
                        }),
                        ready: () => {
                          if (
                            !open() ||
                            uiElement?.querySelector('[aria-label="The brush file viewer failed"]')
                          ) {
                            return true;
                          }

                          const dialog = queryStudioDialog(uiElement, 'ABR brush editor');
                          return Boolean(dialog && dialog.open && dialog.children.length > 1);
                        },
                        actions: {
                          close: () => send({ type: 'closeAbrViewer' })
                        }
                      });
                      return null;
                    }}
                  </Show>
                )}
                <RegionBoundary name="The brush panel" onClose={() => send({ type: 'closeBrushPanel' })}>
                  <Show when={!editing() && ui().brushPanel}>
                    {(open) => (
                      <BrushPanel
                        look={options.brushPanel() ?? 'side'}
                        page={open().page}
                        session={session}
                        services={services}
                        area={canvasArea()}
                        column={(left, width) =>
                          clearColumn(grid.pitch(), zen() ? { panels: [] } : board.board(), session.host.size(), partStretch, canvasArea(), left, width)
                        }
                        side={freeSide()}
                        anchor={open().anchor}
                        hostRow={settingRow}
                        category={{
                          get: () => studioCategory,
                          set: (id) => {
                            studioCategory = id;
                          }
                        }}
                        onPage={(page) => send({ type: 'toggleBrushPanel', page })}
                        onLook={options.setBrushPanel}
                        onPen={() => send({ type: 'openPen', measure: false })}
                        onClose={() => send({ type: 'closeBrushPanel' })}
                      />
                    )}
                  </Show>
                </RegionBoundary>
                <Show when={studio()}>
                  {(open) => {
                    if (paintDebugEnabled) {
                      registerSemanticNode({
                        id: semanticOverlayId('brushStudio'),
                        nodeKind: 'overlay',
                        role: 'dialog',
                        name: () => 'Brush studio',
                        element: () => queryStudioDialog(uiElement, 'Brush studio'),
                        fallbackRect: () => studioViewportFallback(session.host.size(), boardControls()?.debug?.view()),
                        zTier: () => modalZTier(latestUi(), 'brushStudio'),
                        meta: () => {
                          const current = openLegoModal(latestUi(), 'brushStudio') ?? open();
                          return {
                            overlay: 'brushStudio',
                            kind: 'modal',
                            startOnPen: current.startOnPen,
                            measuring: current.measuring,
                            away: boardControls()?.carrying() === true
                          };
                        },
                        ready: () => {
                          const dialog = queryStudioDialog(uiElement, 'Brush studio');
                          return Boolean(dialog && dialog.open);
                        },
                        actions: {
                          close: () => send({ type: 'closeBrushStudio' })
                        }
                      });
                    }

                    return (
                      <RegionBoundary name="The brush studio" onClose={() => send({ type: 'closeBrushStudio' })}>
                        <BrushStudioDialog
                          class={styles.brushStudio}
                          session={{
                            tools: session.tools.brushTools,
                            brush: session.tools.current,
                            library: session.tools.library,
                            pressureCalibration: session.host.pressureCalibration,
                            penPressure: session.host.penPressure
                          }}
                          editor={session.commands.brushStudio}
                          away={boardControls()?.carrying() ?? false}
                          hostRow={settingRow}
                          paneHint={
                            <Show when={!pinHinted()}>
                              <p class={styles.studioPinHint} data-pin-hint>
                                Tap or drag <SketchIcon name="pin" size={16} /> to keep a setting on the board
                              </p>
                            </Show>
                          }
                          penPane={
                            <StudioSettingRow
                              path={path.pen.pressureCurve}
                              kind={penPressureKind}
                              span={studioCurveSpan}
                              look="curve"
                              tall
                              onBoard={onBoard(penPressureKind)}
                              onLift={(event) => boardControls()?.lift(event, penPressureKind, pressureCurveSpan)}
                              onToggle={() => togglePart(penPressureKind, pressureCurveSpan)}
                            />
                          }
                          startOnPen={open().startOnPen}
                          startCategory={studioCategory}
                          onCategory={(id) => {
                            studioCategory = id;
                          }}
                          measuring={open().measuring}
                          onMeasuring={(measuring) => send({ type: 'setMeasuring', measuring })}
                          onClose={() => send({ type: 'closeBrushStudio' })}
                        />
                      </RegionBoundary>
                    );
                  }}
                </Show>
                <RegionBoundary name="The notices">
                  <SessionNotices session={session} area={canvasArea()} ref={setNoticeStack}>
                    <Show when={note()}>
                      {(text) => (
                        <NoticeBar ref={setPopupElement} label="Note" role="dialog">
                          <span role="status">{text()}</span>
                          <button aria-label="Close note" onClick={() => send({ type: 'closePopup' })}>
                            <SketchIcon name="close" size={20} />
                          </button>
                        </NoticeBar>
                      )}
                    </Show>
                  </SessionNotices>
                </RegionBoundary>
              </div>
            </PaintEditor>
          </LegoServicesContext>
        </FaceBoardContext>
      </GridContext>
  );

  return paintDebugEnabled && (semanticTree !== null || inheritedSemanticTree !== null) ? (
    <SemanticTreeContext value={semanticTree}>{renderStudio()}</SemanticTreeContext>
  ) : (
    renderStudio()
  );
}

/** The icon of the part that chooses `tool`, a brush for the brush. */
function toolIcon(tool: string) {
  return partDefinition(`action:${tool}`)?.icon ?? 'brush';
}

/** CSS pixels around the pen that a popup whose changes show on the drawing leaves in view. */
const workedOn = 160;

const zenHint =
  "Zen mode. The pen's side button, the right mouse button, Q or the button at the edge opens the menu; Tab brings the board back.";

/** Names the popup in the semantic tree. The File menu has its own overlay ID. */
function popupOverlay(open: Popup | undefined): 'fileMenu' | 'popup' {
  return open?.kind === 'part' && open.partKind === 'action:file' ? 'fileMenu' : 'popup';
}

/**
 * ARIA role for the transient `.popup` container: `group` for `kind: 'part'` popups so part contents that render their
 * own `role="dialog"` (e.g. value keypad or size grid) do not nest dialogs, and `dialog` for looks and note popups.
 */
function popupRole(open: Popup | undefined): 'group' | 'dialog' {
  return open?.kind === 'part' ? 'group' : 'dialog';
}

/** Accessible label for the transient `.popup` dialog container. */
function popupLabel(open: Popup | undefined, presets: readonly BrushPreset[]): string {
  if (!open) {
    return 'Popup';
  }

  if (open.kind === 'looks') {
    return 'Look chooser';
  }

  if (open.kind === 'note') {
    return 'Note';
  }

  if (open.partKind === 'action:file') {
    return 'File menu';
  }

  return kindLabel(open.partKind, presets);
}

/** Semantic node metadata for an open popup or file menu overlay. */
function popupMeta(overlayName: 'fileMenu' | 'popup', open: Popup | undefined): Record<string, unknown> {
  if (!open) {
    return { overlay: overlayName, kind: 'popup' };
  }

  if (open.kind === 'part') {
    return { overlay: overlayName, kind: 'popup', popupKind: 'part', partKind: open.partKind };
  }

  if (open.kind === 'looks') {
    return { overlay: overlayName, kind: 'popup', popupKind: 'looks', partId: open.id };
  }

  return { overlay: overlayName, kind: 'popup', popupKind: 'note', text: open.text };
}

/** Finds a modal `<dialog>` by `aria-label`, scoped to this studio's `.ui` container first. */
function queryStudioDialog(container: HTMLElement | undefined, ariaLabel: string): HTMLDialogElement | null {
  const selector = `dialog[aria-label="${ariaLabel}"]`;
  return (
    container?.querySelector<HTMLDialogElement>(selector) ??
    (typeof document !== 'undefined' ? document.querySelector<HTMLDialogElement>(selector) : null)
  );
}

/** Fallback full-viewport client rectangle for modal dialogs when unlaid-out in jsdom. */
function studioViewportFallback(
  hostSize: { width: number; height: number },
  boardView?: { left: number; top: number; width: number; height: number }
): Rect | null {
  const left = boardView?.left ?? 0;
  const top = boardView?.top ?? 0;
  const width = boardView?.width ?? hostSize.width;
  const height = boardView?.height ?? hostSize.height;
  return width > 0 && height > 0 ? { left, top, width, height } : null;
}

/** Fallback centered rectangle for the ABR viewer dialog when unlaid-out in jsdom. */
function centeredModalFallbackRect(viewport: Rect | null): Rect | null {
  if (!viewport) {
    return null;
  }

  const width = Math.min(1200, Math.max(0, viewport.width - 24));
  const height = Math.max(0, viewport.height - 40);
  return {
    left: viewport.left + (viewport.width - width) / 2,
    top: viewport.top + (viewport.height - height) / 2,
    width,
    height
  };
}

/** Stacking tier of an open modal dialog, preserving browser top-layer open order (`ui.modals`). */
function modalZTier(state: LegoUi, kind: LegoModalName): number {
  const index = state.modals.findIndex((modal) => modal.kind === kind);
  return 1000 + Math.max(0, index);
}

/** Whether the studio's pin hint was learned on this device: a setting was put on the board from the studio once. */
function readPinHinted() {
  return settingsStore.read(pinHintSeen);
}

/** Retires the pin hint on this device; a refused write keeps it retired until the page closes. */
function keepPinHinted() {
  settingsStore.write(pinHintSeen, true);
}

/** `cell` when it is a positive number of pixels, else `undefined`. */
function validCell(cell: number | undefined) {
  return cell !== undefined && Number.isFinite(cell) && cell > 0 ? cell : undefined;
}

/**
 * The span a number's part shows at in its studio row, where it fills the row whatever its span: a slider one cell
 * high. A part lifted from the row takes the span its name and value need (`namedSliderSpan`).
 */
const studioPartSpan: Span = { columns: 6, rows: 1 };

/** Semantic trees currently owned by a mounted `LegoStudio` instance; dev-only so production tree-shakes it. */
const claimedSemanticTrees = paintDebugEnabled ? new WeakSet<SemanticTree>() : undefined;

/**
 * The span the pen pressure curve's part shows at on the studio's Pen page: a large graph with its name and buttons
 * above it, at least 380 by 316 CSS pixels at the default cell.
 */
const studioCurveSpan: Span = { columns: 12, rows: 10 };

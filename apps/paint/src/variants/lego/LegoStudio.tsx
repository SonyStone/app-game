import { paintDebugEnabled } from '@app-game/paint-core/paintDebugEnabled';
import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, Match, Show, Switch, untrack, useContext } from 'solid-js';
import { AbrViewerDialog } from '../../features/abr';
import { brushSettingName } from '../../features/brush-editor/brushSettingName';
import { BrushStudioDialog } from '../../features/brush/BrushStudioDialog';
import { PaintDebugHost } from '../../features/debug/paintDebug';
import {
  createPaintSession,
  PaintEditor,
  PaintStage,
  SessionNotices,
  StageGuides,
  StageOverlays
} from '../../features/session';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import { besideRect, findPart, safeArea, type Span } from './board';
import { BoardView, type BoardControls } from './BoardView';
import { installLegoDebugSurface } from './debug/legoDebug';
import { FileApplicationControls, type FileCommandSet } from './FileMenu';
import { createFaceBoard, FaceBoardContext } from './GpuFace';
import { cellGap, createGrid, GridContext, plateRadius, referenceCell } from './grid';
import { createKits } from './kits';
import { createLegoServices, LegoServicesContext } from './LegoServices';
import styles from './LegoStudio.module.css';
import { LookChooser } from './LookChooser';
import { chooseLook } from './looks';
import { createLegoOptions, deviceCell } from './options';
import { PartFrame } from './PartFrame';
import { currentKind, partDefinition, partStretch } from './parts';
import { brushSettingKind } from './parts/brushChannels';
import type { Popup } from './parts/definition';
import { penPressureKind, pressureCurveSpan } from './parts/pressureCurve';
import { namedSliderSpan } from './parts/values';
import type { CatalogTarget } from './PartsTray';
import { RegionBoundary } from './RegionBoundary';
import { StudioSettingRow } from './StudioSettingRow';
import { createWorkspaces, type WorkspaceControls } from './workspaces';
import { pinHintSeen, settingsStore } from '../../shared/settings/settingsStore';

/**
 * The Paint interface, a UI built like printed LEGO tiles: panels lie freely on the drawing at 1:1 scale, each a plate
 * of studs, and parts sit on the studs in any whole number of cells. A part shows more the larger it is, like an
 * Android widget: a brush is a stroke sample, then gets its name, then a large sample; a value is a knob that opens a
 * slider, then a slider itself. Parts never overlap; placing or growing one pushes the others aside, and that is how
 * a panel grows. Only popups float over them. A part with several looks, such as a color picker or a value, takes
 * the one chosen for its size. A color swatch opens a panel of its own, built like any other; panels can be kept as
 * kits and placed again.
 *
 * Layout editing is entered via File → Edit layout or Parts & Options → Interface → Edit layout; a browser Back with
 * nothing to close opens Parts & Options, whose File section holds the file commands too, so both are at hand on an
 * empty board. The board shown is the active workspace's (`createWorkspaces`): Photoshop-like, Procreate-like or the
 * user's Custom board, switched from Parts & Options → Workspaces or the Workspace part. The drawing stays 1:1
 * throughout; a draggable Edit bar placed on a free spot opens the modal Parts catalog (`PartsTray`) and finishes
 * editing (see `BoardView`). The boards and the active workspace are kept per device; the grid's cell is one for all
 * workspaces.
 *
 * The "Brush settings" part opens the brush studio over everything, in the board's plates and tiles: each number
 * setting there is its value part itself, and the Pen page the pen pressure curve's part (`StudioSettingRow`); a
 * row's grip lifts a new part of it onto the board, in edit mode or not; the studio gets out of the way while the part
 * is carried and comes back once it lands. Pen pressure lives on the studio's Pen page: the "Pressure calibration"
 * part opens the studio there, and the curve's Measure, on the board or on that page, runs the calibration steps
 * there, drawn on the studio's pad.
 *
 * The "Options" part and the File menu's Options open the editor's own settings over everything (`OptionsSheet`),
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
  const [editing, setEditing] = createSignal(false);
  /** Which section the unified Options & Parts dialog is open on, or `undefined` while closed. */
  const [catalog, setCatalog] = createSignal<CatalogTarget>();
  /** The swatch whose panel is open; see `BoardView`. */
  const [openPanel, setOpenPanel] = createSignal<string>();
  const [popup, setPopup] = createSignal<{ popup: Popup; rect: DOMRect }>();
  const [popupElement, setPopupElement] = createSignal<HTMLElement>();
  const popupSize = createElementSize(popupElement);
  const debugHost = paintDebugEnabled && useContext(PaintDebugHost);
  const session = createPaintSession({
    debugBridge: debugHost,
    panel: () => {
      const open = popup()?.popup;

      return open?.kind === 'part' ? open.partKind : open?.kind;
    }
  });
  const faceBoard = createFaceBoard(session);
  /** Whether the brush studio, opened by the "Brush settings" part, covers the screen. */
  const [studioOpen, setStudioOpen] = createSignal(false);
  /** Whether the studio opens on its Pen page, as the pressure parts open it. */
  const [studioOnPen, setStudioOnPen] = createSignal(false);
  /** The board's commands, which the studio's rows lift new parts with; set by the board as it is made. */
  const [boardControls, setBoardControls] = createSignal<BoardControls | undefined>(undefined, { ownedWrite: true });
  const reportSavingError = (message: string) =>
    session.setError((current) => current ?? { kind: 'lego', code: 'storage', message });
  /** The workspaces on this device; the board shown and edited is the active one's. */
  const workspaces = createWorkspaces(reportSavingError);
  const board = workspaces.board;
  /** The editor's options on this device, read before the first layout. */
  const options = createLegoOptions();
  /** The cell: the user's choice, else the host's, else the device's default. */
  const grid = createGrid(() => options.cell() ?? validCell(props.cellSize) ?? deviceCell());
  /** Whether the studio's Pen page runs the calibration steps. */
  const [penMeasuring, setPenMeasuring] = createSignal(false);
  const [abrViewer, setAbrViewer] = createSignal<'open' | 'closed'>();
  /** Open modal dialogs in bottom-to-top stacking order, matching the browser top layer. */
  const [modalOrder, setModalOrder] = createSignal<readonly LegoModalName[]>([]);
  const pushModal = (name: LegoModalName) =>
    setModalOrder((stack) => [...stack.filter((entry) => entry !== name), name]);
  const dropModal = (name: LegoModalName) =>
    setModalOrder((stack) => stack.filter((entry) => entry !== name));
  const openCatalog = (target: CatalogTarget) => {
    const wasOpen = untrack(catalog) !== undefined;
    setCatalog(target);
    if (!wasOpen) {
      pushModal('catalog');
    }
  };
  const closeCatalog = () => {
    setCatalog(undefined);
    dropModal('catalog');
  };
  const openStudio = () => {
    const wasOpen = untrack(studioOpen);
    setStudioOpen(true);
    if (!wasOpen) {
      pushModal('brushStudio');
    }
  };
  const closeStudio = () => {
    setPenMeasuring(false);
    setStudioOpen(false);
    dropModal('brushStudio');
  };
  const openAbrViewer = () => {
    const wasOpen = untrack(abrViewer) === 'open';
    setAbrViewer('open');
    if (!wasOpen) {
      pushModal('abrViewer');
    }
  };
  const closeAbrViewer = () => {
    setAbrViewer('closed');
    dropModal('abrViewer');
  };
  createEffect(
    () => [
      workspaces.active(), board.board(), grid.pitch(), editing(), catalog(), openPanel(), popup(),
      popupSize.width, popupSize.height, studioOpen(), studioOnPen(), penMeasuring(), abrViewer(),
      boardControls()?.carrying()
    ],
    faceBoard.invalidate
  );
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
   * panel, which belong to the board being left; edit mode and Parts & Options stay as they are, and the board drops
   * its drag and selection itself (see `BoardView`).
   */
  const workspaceControls: WorkspaceControls = {
    list: workspaces.list,
    active: workspaces.active,
    boardOf: workspaces.boardOf,
    edited: workspaces.edited,
    reset: workspaces.reset,
    view: session.size,
    stretch: partStretch,
    switchTo(id) {
      setPopup(undefined);
      setOpenPanel(undefined);
      workspaces.switchTo(id);
    }
  };

  const enterEdit = () => {
    setPopup(undefined);
    setOpenPanel(undefined);
    closeCatalog();
    setEditing(true);
  };
  const exitEdit = () => {
    setPopup(undefined);
    setOpenPanel(undefined);
    closeCatalog();
    setEditing(false);
  };

  const services = createLegoServices(
    session,
    () => {
      setStudioOnPen(false);
      openStudio();
    },
    (measure) => {
      if (measure) {
        setPenMeasuring(true);
      }

      if (!studioOpen()) {
        setStudioOnPen(true);
        openStudio();
      }
    },
    () => {
      setPopup(undefined);
      openAbrViewer();
    },
    {
      cell: grid.cell,
      setCell: options.setCell,
      open: () => {
        setPopup(undefined);
        openCatalog('interface');
      },
      editLayout: enterEdit,
      workspaces: workspaceControls
    }
  );
  /** A setting's part as it leaves the studio: a slider with room for its full name and value. */
  const liftedSpan = (kind: string) => namedSliderSpan(kind, services, grid.minimumSpan) ?? studioPartSpan;
  /** Whether a part of `kind` lies on the board. */
  const onBoard = (kind: string) =>
    board.board().panels.some((panel) => panel.parts.some((part) => currentKind(part.kind) === kind));
  const kits = createKits(reportSavingError);
  /** Workspace cards in Parts & Options switch through the same operator as the board part. */
  const sheetWorkspaces: WorkspaceControls = {
    ...workspaceControls,
    switchTo(id) {
      void services.operators.dispatch('workspace.switch', { id }, { source: 'menu' });
    }
  };
  /** The file commands of Parts & Options' File section, dispatched through the session operator registry. */
  const files: FileCommandSet = {
    get ready() {
      return services.files.ready();
    },
    import: (file) => services.operators.dispatch('file.import', { file }, { source: 'menu' }),
    download: () => services.operators.dispatch('file.download', undefined, { source: 'menu' }),
    png: () => services.operators.dispatch('file.exportPng', undefined, { source: 'menu' }),
    psd: () => services.operators.dispatch('file.exportPsd', undefined, { source: 'menu' }),
    place: (file) => services.operators.dispatch('file.placeImage', { file }, { source: 'menu' })
  };

  const closePanel = () => {
    // Escape and the Android back gesture close the topmost dialog first, keeping its changes, as Done does.
    const topModal = untrack(modalOrder).at(-1);
    if (topModal === 'catalog' && catalog() !== undefined) {
      closeCatalog();
      return true;
    }

    if (topModal === 'brushStudio' && studioOpen()) {
      closeStudio();
      return true;
    }

    if (topModal === 'abrViewer' && abrViewer() === 'open') {
      closeAbrViewer();
      return true;
    }

    if (catalog() !== undefined) {
      closeCatalog();
      return true;
    }

    if (studioOpen()) {
      closeStudio();
      return true;
    }

    if (abrViewer() === 'open') {
      closeAbrViewer();
      return true;
    }

    if (popup()) {
      setPopup(undefined);
      return true;
    }

    if (openPanel()) {
      setOpenPanel(undefined);
      return true;
    }

    if (editing()) {
      exitEdit();
      return true;
    }

    return false;
  };

  session.createShortcuts({
    // A Back with nothing to close opens Parts & Options, which leads to Edit layout: the way in on an empty board.
    openMenu: () => openCatalog('interface'),
    closePanel
  });

  // A press anywhere but in the popup closes it; the press goes on to draw or to press a part.
  createEventListener(
    window,
    'pointerdown',
    (event) => {
      const element = popupElement();
      if (popup() && !(event.target instanceof Node && element?.contains(event.target))) {
        setPopup(undefined);
      }
    },
    { capture: true }
  );

  // The library lists the user's presets for the board and the catalog.
  void session.library.loadAll();

  /** The width the panels docked to the right edge take, which the Exit link stands clear of. */
  const rightInset = () => {
    const size = session.size();
    const area = safeArea(grid.pitch(), board.board(), size, editing(), partStretch);
    return Math.max(0, size.width - area.left - area.width);
  };

  const popupPlace = () => {
    const open = popup();
    if (!open) {
      return undefined;
    }

    // Placed by its measured size inside `safeArea`; it stays hidden until measured.
    const size = session.size();
    return besideRect(
      open.rect,
      { width: popupSize.width ?? 0, height: popupSize.height ?? 0 },
      size,
      safeArea(grid.pitch(), board.board(), size, editing(), partStretch)
    );
  };

  if (paintDebugEnabled && debugHost) {
    installLegoDebugSurface({
      session,
      workspaces,
      grid,
      kits,
      boardControls,
      editing,
      exitEdit,
      catalog,
      openCatalog,
      closeCatalog,
      openPanel,
      setOpenPanel,
      popup,
      setPopup,
      popupElement,
      popupPlace,
      popupSize,
      studioOpen,
      studioOnPen,
      penMeasuring,
      closeStudio,
      abrViewer,
      closeAbrViewer,
      modalOrder,
      closeTopmostOverlay: closePanel
    });
  }

  return (
    <GridContext value={grid}>
      <FaceBoardContext value={faceBoard}>
        <LegoServicesContext value={services}>
          <PaintEditor
            session={session}
            class={styles.editor}
            style={{
              '--lego-cell': `${grid.cell()}px`,
              '--lego-gap': `${cellGap}px`,
              '--lego-hit-size': `${referenceCell}px`,
              '--lego-radius': `${plateRadius(grid.cell())}px`
            }}
          >
            <PaintStage session={session} class={styles.workspace}>
              <StageGuides session={session} />
              <StageOverlays session={session} />
            </PaintStage>
            <div class={styles.ui}>
              <RegionBoundary
                name="The board"
                actions={(retry) => (
                  <button
                    type="button"
                    class={styles.editButton}
                    onClick={() => {
                      exitEdit();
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
                    onOpenCatalog={openCatalog}
                    onCloseCatalog={closeCatalog}
                    onEnterEdit={() => {
                      void services.operators.dispatch('studio.editLayout', undefined, { source: 'menu' });
                    }}
                    onExitEdit={exitEdit}
                    openPanel={openPanel()}
                    onOpenPanel={setOpenPanel}
                    onPopup={(anchor, next) => setPopup({ popup: next, rect: anchor.getBoundingClientRect() })}
                    ref={setBoardControls}
                  />
                </FileApplicationControls>
              </RegionBoundary>
              <RegionBoundary name="The popup" onClose={() => setPopup(undefined)}>
                <Show when={popup() && popupPlace()}>
                  {(place) => (
                    <div
                      ref={setPopupElement}
                      class={styles.popup}
                      data-lego-overlay={paintDebugEnabled ? popupOverlay(popup()?.popup) : undefined}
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
                                onDone={() => setPopup(undefined)}
                              />
                            </FileApplicationControls>
                          )}
                        </Match>
                        <Match when={popup()?.popup.kind === 'note' && popup()!.popup}>
                          {(open) => (
                            <PartFrame kind="Note">
                              <p class={styles.note}>{(open() as Extract<Popup, { kind: 'note' }>).text}</p>
                            </PartFrame>
                          )}
                        </Match>
                      </Switch>
                    </div>
                  )}
                </Show>
              </RegionBoundary>
              <Show when={props.experimentsHref}>
                {(href) => (
                  <a class={styles.editButton} style={{ right: `${12 + rightInset()}px` }} href={href()}>
                    Exit
                  </a>
                )}
              </Show>
              <Show when={abrViewer() !== undefined}>
                <RegionBoundary
                  name="The brush file viewer"
                  onClose={() => {
                    setAbrViewer(undefined);
                    dropModal('abrViewer');
                  }}
                >
                  <AbrViewerDialog
                    open={abrViewer() === 'open'}
                    close={closeAbrViewer}
                    mixing={session.brush().mixing}
                    onMixingChange={(mixing) => session.tools.updateBrush({ mixing })}
                    onUseBrush={session.presets.useBrush}
                  />
                </RegionBoundary>
              </Show>
              <Show when={studioOpen()}>
                <RegionBoundary name="The brush studio" onClose={closeStudio}>
                  <BrushStudioDialog
                    class={styles.brushStudio}
                    session={session}
                    editor={services.brushEditor}
                    away={boardControls()?.carrying() ?? false}
                    hostRow={(setting, category) => {
                      const kind = brushSettingKind(setting.id);
                      if (!partDefinition(kind)) {
                        return undefined;
                      }

                      return (
                        <StudioSettingRow
                          kind={kind}
                          span={studioPartSpan}
                          look="slider"
                          label={brushSettingName(category, setting)}
                          name={setting.label}
                          onBoard={onBoard(kind)}
                          onLift={(event) => {
                            learnPin();
                            boardControls()?.lift(event, kind, liftedSpan(kind));
                          }}
                          onPlace={() => {
                            learnPin();
                            boardControls()?.place(kind, liftedSpan(kind));
                          }}
                        />
                      );
                    }}
                    paneHint={
                      <Show when={!pinHinted()}>
                        <p class={styles.studioPinHint} data-pin-hint>
                          Drag <SketchIcon name="pin" size={16} /> to keep a setting on the board
                        </p>
                      </Show>
                    }
                    penPane={
                      <StudioSettingRow
                        kind={penPressureKind}
                        span={studioCurveSpan}
                        look="curve"
                        tall
                        label="Pen pressure"
                        onBoard={onBoard(penPressureKind)}
                        onLift={(event) => boardControls()?.lift(event, penPressureKind, pressureCurveSpan)}
                        onPlace={() => boardControls()?.place(penPressureKind, pressureCurveSpan)}
                      />
                    }
                    startOnPen={studioOnPen()}
                    measuring={penMeasuring()}
                    onMeasuring={setPenMeasuring}
                    onClose={closeStudio}
                  />
                </RegionBoundary>
              </Show>
              <RegionBoundary name="The notices">
                <SessionNotices session={session} />
              </RegionBoundary>
            </div>
          </PaintEditor>
        </LegoServicesContext>
      </FaceBoardContext>
    </GridContext>
  );
}

/** The `data-lego-overlay` name the debug surface finds an open popup by. */
function popupOverlay(open: Popup | undefined) {
  return open?.kind === 'part' && open.partKind === 'action:file' ? 'fileMenu' : 'popup';
}

/** Modal dialog identifiers tracked in bottom-to-top browser top-layer order; Escape and Back close the last first. */
export type LegoModalName = 'catalog' | 'abrViewer' | 'brushStudio';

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

/**
 * The span the pen pressure curve's part shows at on the studio's Pen page: a large graph with its name and buttons
 * above it, at least 380 by 316 CSS pixels at the default cell.
 */
const studioCurveSpan: Span = { columns: 12, rows: 10 };

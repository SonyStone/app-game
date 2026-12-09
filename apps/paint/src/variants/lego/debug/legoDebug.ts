import { flush, onCleanup, untrack } from 'solid-js';
import type { FaceMode } from '../../../features/developer';
import type { ExecutionMode } from '../../../features/engine';
import type { PaintSession } from '../../../features/session';
import type { LegoModalName } from '../LegoStudio';
import {
  cellGap,
  findPart,
  freeSpot,
  maxSpan,
  ownedPanel,
  panelPadding,
  partData,
  partsBounds,
  safeArea,
  type Board,
  type Cell,
  type DockSide,
  type Panel,
  type Part,
  type Point,
  type Rect,
  type Span
} from '../board';
import {
  insideRect,
  partHeightPx,
  putAwaySelectedBoard,
  type BoardViewMetrics,
  type VisiblePanelEntry
} from '../boardView/boardGeometry';
import {
  pinnedOrigins,
  tapDistance,
  type BoardInteractionEvent,
  type BoardInteractionResult,
  type Drag
} from '../boardView/boardInteraction';
import type { BoardControls, BoardDebugBridge } from '../BoardView';
import { partJoins, type Joins } from '../fusion';
import { plateRadius, type createGrid } from '../grid';
import type { createKits } from '../kits';
import { kindLabel, lookOf, partDefaultSpan, partDefinition, partGroup, partStretch } from '../parts';
import type { Popup } from '../parts/definition';
import type { CatalogTarget } from '../PartsTray';
import { openChain, visiblePanels } from '../windows';
import type { WorkspaceId, Workspaces } from '../workspaces';

declare global {
  var __paintLegoDebug: LegoDebugApi | undefined;
}

/**
 * Installs the dev-only LEGO UI introspection surface on `globalThis.__paintLegoDebug` under the current Solid
 * owner, maintaining a stack of live studio mounts so disposing a newer mount restores the previous active studio.
 * Creates no signals or effects; all reads execute inside `untrack(..., false)`.
 */
export function installLegoDebugSurface(host: LegoDebugHost): LegoDebugApi {
  let disposed = false;
  const lifetime = new AbortController();

  const api: LegoDebugApi = {
    getUiState,
    hitTest,
    act
  };

  installedSurfaces.push(api);
  globalThis.__paintLegoDebug = api;
  onCleanup(() => {
    disposed = true;
    lifetime.abort(new Error('The LEGO debug surface was disposed.'));
    const index = installedSurfaces.lastIndexOf(api);
    if (index !== -1) {
      installedSurfaces.splice(index, 1);
    }

    if (globalThis.__paintLegoDebug === api) {
      const previous = installedSurfaces.at(-1);
      if (previous) {
        globalThis.__paintLegoDebug = previous;
      } else {
        delete globalThis.__paintLegoDebug;
      }
    }
  });

  return api;

  function getUiState(): LegoUiState {
    return untrack(() => buildUiState(host), false);
  }

  function hitTest(point: Point): LegoUiHitTestResult {
    return untrack(() => performHitTest(host, point), false);
  }

  async function act(action: LegoUiAction): Promise<LegoUiActionResult> {
    if (disposed) {
      return { ok: false, error: { code: 'disposed', message: 'The LEGO debug surface has been disposed.' } };
    }

    if (!action || typeof action !== 'object' || typeof (action as { type?: unknown }).type !== 'string') {
      return {
        ok: false,
        error: { code: 'invalid_action', message: 'Action must be an object with a string `type`.' },
        state: getUiState()
      };
    }

    const outcome = await untrack(() => executeAction(host, action), false);
    if (!outcome.ok) {
      return {
        ok: false,
        error: outcome.error,
        state: disposed ? undefined : getUiState()
      };
    }

    const settled = await settleAction(host, outcome.waitForReady, lifetime.signal);
    if (disposed) {
      return { ok: false, error: { code: 'disposed', message: 'The LEGO debug surface was disposed during action.' } };
    }

    return {
      ok: true,
      settled,
      state: getUiState(),
      ...(outcome.createdPartId !== undefined ? { createdPartId: outcome.createdPartId } : {}),
      ...(outcome.createdPanelId !== undefined ? { createdPanelId: outcome.createdPanelId } : {})
    };
  }
}

/** Dev-only LEGO UI introspection and action surface registered on `globalThis.__paintLegoDebug`. */
export type LegoDebugApi = {
  /**
   * Returns an untracked, JSON-serializable snapshot of the live LEGO board, parts, workspace, and overlays.
   *
   * Part rects are the laid-out target geometry. A `.part` animates `left`, `top`, `width` and `height` for 120 ms, so
   * while one runs (a part just moved or resized, or the stretched part of a freshly loaded sidebar) its DOM box still
   * differs from the reported rect. Await `document.getAnimations()` before comparing the two.
   */
  getUiState(): LegoUiState;
  /**
   * Returns the topmost overlay, part, panel, or board area at client coordinate `{ x, y }` with local coordinates.
   *
   * In a real browser with laid-out DOM, hit order comes directly from `document.elementsFromPoint` mapped back via
   * `data-lego-overlay`, modal dialog labels, `data-part`, and `data-panel`. In headless DOM environments without
   * layout (such as jsdom), it falls back to geometric hit-testing over overlays (in modal stack and z-index order)
   * and visible panels (in CSS z-index and paint order).
   */
  hitTest(point: Point): LegoUiHitTestResult;
  /**
   * Runs one UI action through the same operator, reducer, or host opener a user uses, refusing unreachable states
   * with a typed error instead of bypassing UI rules.
   *
   * Overlay open/close and edit-mode actions await DOM mount/unmount readiness (including lazy ABR viewer content) and
   * report `settled: 'ready'`; board layout mutations flush Solid and await one animation frame, reporting
   * `settled: 'layout'` while CSS transitions (such as `.part`'s 120 ms slide) may still be animating.
   */
  act(action: LegoUiAction): Promise<LegoUiActionResult>;
};

/** Live studio state accessors and callbacks supplied by `LegoStudio` to `installLegoDebugSurface`. */
export type LegoDebugHost = {
  session: Pick<PaintSession, 'size' | 'library' | 'developer' | 'engine' | 'operators'>;
  workspaces: Pick<Workspaces, 'list' | 'active' | 'board' | 'edited'>;
  grid: ReturnType<typeof createGrid>;
  kits: Pick<ReturnType<typeof createKits>, 'findSame'>;
  boardControls: () => BoardControls | undefined;
  editing: () => boolean;
  exitEdit: () => void;
  catalog: () => CatalogTarget | undefined;
  openCatalog: (target: CatalogTarget) => void;
  closeCatalog: () => void;
  openPanel: () => string | undefined;
  setOpenPanel: (owner: string | undefined) => void;
  popup: () => { popup: Popup; rect: DOMRect } | undefined;
  setPopup: (next: { popup: Popup; rect: DOMRect } | undefined) => void;
  popupElement: () => HTMLElement | undefined;
  popupPlace: () => Point | undefined;
  popupSize: { readonly width: number | null; readonly height: number | null };
  studioOpen: () => boolean;
  studioOnPen: () => boolean;
  penMeasuring: () => boolean;
  closeStudio: () => void;
  abrViewer: () => 'open' | 'closed' | undefined;
  closeAbrViewer: () => void;
  /** Currently open modal dialogs in bottom-to-top stacking order. */
  modalOrder: () => readonly LegoModalName[];
  /** Runs the studio's Escape / Back close chain, returning whether an overlay or mode was closed. */
  closeTopmostOverlay: () => boolean;
};

/** JSON-serializable snapshot of the live LEGO studio UI. */
export type LegoUiState = {
  board: LegoUiBoardGeometry;
  panels: LegoUiPanel[];
  parts: LegoUiPart[];
  workspace: {
    id: WorkspaceId;
    name: string;
    edited: boolean;
    available: { id: WorkspaceId; name: string; edited: boolean }[];
  };
  editing: boolean;
  overlays: LegoUiOverlay[];
  selection: {
    partIds: string[];
    rect: LegoUiRect | null;
    sizablePartId: string | null;
    openPanelOwner: string | null;
  };
  focus: {
    activeElement: {
      tag: string;
      role: string | null;
      ariaLabel: string | null;
      partId: string | null;
    } | null;
  };
  theme: {
    name: string;
    colorScheme: 'light' | 'dark';
    faceMode: FaceMode;
    plateRadius: number;
  };
  executionMode: ExecutionMode | null;
};

/** Rectangle in client CSS pixels. */
export type LegoUiRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

/** Part grid position and span on its panel. */
export type LegoUiCellRect = {
  column: number;
  row: number;
  columns: number;
  rows: number;
};

/** Board grid metrics and viewport geometry in client CSS pixels. */
export type LegoUiBoardGeometry = {
  cellSize: number;
  cellGap: number;
  pitch: number;
  panelPadding: number;
  /** Whole grid columns fitting inside the viewport at the current pitch. */
  columns: number;
  /** Whole grid rows fitting inside the viewport at the current pitch. */
  rows: number;
  /** Board viewport rectangle in client CSS pixels. */
  viewport: LegoUiRect;
  /** Viewport area clear of docked sidebars, in client CSS pixels. */
  safeArea: LegoUiRect;
};

/** One panel on the active workspace board. */
export type LegoUiPanel = {
  id: string;
  /** Panel bounding box in client CSS pixels, or `null` when hidden (e.g. a closed swatch folder). */
  rect: LegoUiRect | null;
  /** Client coordinates of cell (0, 0) on this panel, or `null` when hidden. */
  origin: Point | null;
  bounds: LegoUiCellRect;
  partIds: string[];
  floating: boolean;
  dock?: DockSide;
  /** True when docked to a screen edge or pinned during an active drag. */
  pinned: boolean;
  visible: boolean;
  owner?: string;
  /** Matching ready or saved kit id when this panel matches a kit layout. */
  kit?: string;
};

/** One placed part on the active workspace board. */
export type LegoUiPart = {
  id: string;
  panelId: string;
  kind: string;
  label: string;
  /** Matching kit id when this part's panel matches a ready or saved kit layout. */
  kit?: string;
  /** Cell coordinates and span on its panel (rendered span when visible, stored span when hidden). */
  cell: LegoUiCellRect;
  /** Part bounding box in client CSS pixels, or `null` when its panel is currently hidden. */
  rect: LegoUiRect | null;
  /** Resolved visual look id, or `null` for single-look parts. */
  look: string | null;
  /** Active face rendering mode (`dom`, `gpu-canvas`, or `gpu-overlay`). */
  faceMode: FaceMode;
  floating: boolean;
  dock?: DockSide;
  /** True when its panel is docked to a screen edge or pinned during an active drag. */
  pinned: boolean;
  /** False for parts inside closed owned folders (e.g. a collapsed swatch panel). */
  visible: boolean;
  selected: boolean;
  carried: boolean;
  owner?: string;
};

/** Names of inspectable overlays reported in `LegoUiState.overlays`. */
export type LegoUiOverlayType =
  | 'selectionBar'
  | 'editBar'
  | 'discardCapsule'
  | 'spawnMenu'
  | 'fileMenu'
  | 'popup'
  | 'catalog'
  | 'abrViewer'
  | 'brushStudio';

/** Open overlay descriptor in bottom-to-top stacking order. */
export type LegoUiOverlay = {
  name: LegoUiOverlayType;
  kind: 'bar' | 'menu' | 'popup' | 'modal';
  rect: LegoUiRect | null;
  props: Record<string, unknown>;
};

/** Result of hit-testing a client coordinate `{ x, y }` against overlays, parts, panels, and the board. */
export type LegoUiHitTestResult =
  | {
      hit: true;
      target: 'overlay';
      point: Point;
      local: Point;
      overlay: LegoUiOverlay;
    }
  | {
      hit: true;
      target: 'part';
      point: Point;
      local: Point;
      cell: Cell;
      partId: string;
      panelId: string;
      kind: string;
      rect: LegoUiRect;
    }
  | {
      hit: true;
      target: 'panel';
      point: Point;
      local: Point;
      cell: Cell;
      panelId: string;
      rect: LegoUiRect;
    }
  | {
      hit: true;
      target: 'board';
      point: Point;
      local: Point;
      rect: LegoUiRect;
    }
  | {
      hit: false;
      target: 'none';
      point: Point;
      local: null;
    };

/** Overlay identifiers accepted by `openOverlay` and `closeOverlay` actions. */
export type LegoUiOverlayName =
  | 'catalog'
  | 'brushStudio'
  | 'abrViewer'
  | 'fileMenu'
  | 'spawnMenu'
  | 'popup'
  | 'swatchPanel'
  | 'editLayout';

/** Discriminated union of UI actions executed through the same paths as user interactions and operators. */
export type LegoUiAction =
  | {
      type: 'openOverlay';
      overlay: LegoUiOverlayName;
      /** Catalog section (`'parts'` or `'interface'`). Defaults to `'parts'`. */
      target?: CatalogTarget;
      /** Anchor point in client CSS pixels when opening `spawnMenu`. Defaults to the center of `safeArea`. */
      at?: Point;
      /** Target part id when opening a look chooser (`popup`), part popup, or swatch folder (`swatchPanel`). */
      partId?: string;
      /** Target part kind when opening a part `popup` (e.g. `'action:brushes'`, `'action:file'`). */
      partKind?: string;
      /** Opens `brushStudio` on its Pen page when true. */
      startOnPen?: boolean;
      /** Starts pen pressure calibration steps when opening `brushStudio` on its Pen page. */
      measure?: boolean;
    }
  | {
      type: 'closeOverlay';
      /** Overlay to close; omit to close the actual topmost open overlay (same as Escape / Back). */
      overlay?: LegoUiOverlayName;
    }
  | {
      type: 'setEditing';
      editing: boolean;
    }
  | {
      type: 'selectPart';
      /** Part id to select, or `null` to clear selection. */
      partId: string | null;
      /** Optional multiple visible part ids to select together (overrides `partId` when supplied). */
      partIds?: readonly string[];
    }
  | {
      type: 'movePart';
      partId: string;
      /** Target cell on `panelId` (or the part's current panel when omitted). */
      cell: Cell;
      /** Optional destination panel id; defaults to the part's current panel. */
      panelId?: string;
      /** Optional new span applied after the move when the part is eligible to resize. */
      span?: Span;
    }
  | {
      type: 'resizePart';
      partId: string;
      span: Span;
    }
  | {
      type: 'spawnPart';
      /** Part kind from the registry (or `'floating'` for an empty floating plate). */
      kind: string;
      /** Optional span; defaults to `partDefaultSpan(kind)`. */
      span?: Span;
      /** Optional destination visible panel id; omit to place on a new panel at `freeSpot`. */
      panelId?: string;
      /** Target cell when `panelId` is specified; defaults to `{ column: 0, row: 0 }`. */
      cell?: Cell;
    }
  | {
      type: 'removePart';
      partId: string;
    }
  | {
      type: 'switchWorkspace';
      workspaceId: WorkspaceId;
    };

/** Typed error codes returned by `act()` for invalid, unknown, busy, or disallowed actions. */
export type LegoUiErrorCode =
  | 'unknown_action'
  | 'invalid_action'
  | 'unknown_overlay'
  | 'unknown_part'
  | 'unknown_panel'
  | 'unknown_kind'
  | 'unknown_workspace'
  | 'busy'
  | 'precondition_failed'
  | 'disposed';

/** Structured failure detail returned by `act()` instead of throwing on bad input. */
export type LegoUiActionError = {
  code: LegoUiErrorCode;
  message: string;
};

/** Readiness level reached when `act()` resolves: `'ready'` for awaited overlay DOM readiness, `'layout'` for one committed frame. */
export type LegoUiSettledMode = 'ready' | 'layout';

/** Result returned by `act()` after flushing Solid updates and settling. */
export type LegoUiActionResult =
  | {
      ok: true;
      settled: LegoUiSettledMode;
      state: LegoUiState;
      createdPartId?: string;
      createdPanelId?: string;
    }
  | {
      ok: false;
      error: LegoUiActionError;
      state?: LegoUiState;
    };

type BoardLayoutSnapshot = {
  debug: BoardDebugBridge | undefined;
  board: Board;
  editing: boolean;
  openPanelOwner: string | undefined;
  cellSize: number;
  pitch: number;
  view: BoardViewMetrics;
  overlayOrigin: Point;
  visible: readonly VisiblePanelEntry[];
  area: Rect;
  drag: Drag | undefined;
};

/** Builds a complete, JSON-serializable snapshot of the live LEGO UI without tracking reactive reads. */
function buildUiState(host: LegoDebugHost): LegoUiState {
  const layout = readBoardLayout(host);
  const { debug, board, editing, openPanelOwner, cellSize, pitch, view, visible, area, drag } = layout;
  const pinned = pinnedOrigins(drag);
  const selectedSet = debug ? debug.selection() : emptyIdSet;
  const faceMode = host.session.developer.faceMode();
  const presets = host.session.library.presets();
  const panels: LegoUiPanel[] = [];
  const parts: LegoUiPart[] = [];
  const seenPanels = new Set<string>();

  for (const entry of visible) {
    seenPanels.add(entry.panel.id);
    collectPanelAndParts(
      entry.panel,
      entry,
      view,
      pitch,
      host.grid,
      host.kits,
      presets,
      faceMode,
      editing,
      selectedSet,
      pinned,
      debug,
      panels,
      parts
    );
  }

  for (const panel of board.panels) {
    if (seenPanels.has(panel.id)) {
      continue;
    }

    seenPanels.add(panel.id);
    collectPanelAndParts(
      panel,
      undefined,
      view,
      pitch,
      host.grid,
      host.kits,
      presets,
      faceMode,
      editing,
      selectedSet,
      pinned,
      debug,
      panels,
      parts
    );
  }

  const activeWorkspaceId = host.workspaces.active();
  const activeWorkspaceMeta =
    host.workspaces.list.find((entry) => entry.id === activeWorkspaceId) ?? host.workspaces.list[0]!;
  const viewport: LegoUiRect = { left: view.left, top: view.top, width: view.width, height: view.height };
  const safeAreaClient: LegoUiRect = {
    left: view.left + area.left,
    top: view.top + area.top,
    width: area.width,
    height: area.height
  };
  const rawSelectionRect = debug?.boardSelectionRect();
  const selectionClientRect: LegoUiRect | null = rawSelectionRect
    ? {
        left: view.left + rawSelectionRect.left,
        top: view.top + rawSelectionRect.top,
        width: rawSelectionRect.width,
        height: rawSelectionRect.height
      }
    : null;
  const overlays = collectOverlays(host, layout, viewport);

  return {
    board: {
      cellSize,
      cellGap,
      pitch,
      panelPadding,
      columns: view.width > 0 ? Math.floor((view.width + cellGap) / pitch) : 0,
      rows: view.height > 0 ? Math.floor((view.height + cellGap) / pitch) : 0,
      viewport,
      safeArea: safeAreaClient
    },
    panels,
    parts,
    workspace: {
      id: activeWorkspaceId,
      name: activeWorkspaceMeta.name,
      edited: host.workspaces.edited(activeWorkspaceId),
      available: host.workspaces.list.map((entry) => ({
        id: entry.id,
        name: entry.name,
        edited: host.workspaces.edited(entry.id)
      }))
    },
    editing,
    overlays,
    selection: {
      partIds: [...selectedSet],
      rect: selectionClientRect,
      sizablePartId: debug?.sizable()?.part.id ?? null,
      openPanelOwner: openPanelOwner ?? null
    },
    focus: {
      activeElement: describeActiveElement()
    },
    theme: readTheme(debug?.layer(), cellSize, faceMode),
    executionMode: readExecutionMode(host.session.engine)
  };
}

function readBoardLayout(host: LegoDebugHost): BoardLayoutSnapshot {
  const debug = host.boardControls()?.debug;
  const board = host.workspaces.board.board();
  const editing = host.editing();
  const openPanelOwner = host.openPanel();
  const cellSize = host.grid.cell();
  const pitch = host.grid.pitch();
  const view: BoardViewMetrics = debug ? debug.view() : { left: 0, top: 0, ...host.session.size() };
  const overlayOrigin: Point = debug ? debug.overlay() : { x: view.left, y: view.top };
  const visible = debug
    ? debug.visible()
    : visiblePanels(pitch, board, openPanelOwner, editing, view, undefined, partStretch);
  const area = debug ? debug.boardSafeArea() : safeArea(pitch, board, view, editing, partStretch);
  const drag = debug?.drag();

  return { debug, board, editing, openPanelOwner, cellSize, pitch, view, overlayOrigin, visible, area, drag };
}

function collectPanelAndParts(
  panel: Panel,
  entry: VisiblePanelEntry | undefined,
  view: BoardViewMetrics,
  pitch: number,
  grid: ReturnType<typeof createGrid>,
  kits: Pick<ReturnType<typeof createKits>, 'findSame'>,
  presets: ReturnType<PaintSession['library']['presets']>,
  faceMode: FaceMode,
  editing: boolean,
  selectedSet: ReadonlySet<string>,
  pinned: ReadonlyMap<string, Point> | undefined,
  debug: BoardDebugBridge | undefined,
  panels: LegoUiPanel[],
  parts: LegoUiPart[]
) {
  const panelBounds = partsBounds(panel.parts);
  const kitId = kits.findSame(panel.parts, panel.floating)?.id;
  const isPinned = panel.dock !== undefined || pinned?.has(panel.id) === true;

  panels.push({
    id: panel.id,
    rect: entry
      ? {
          left: view.left + entry.frame.rect.left,
          top: view.top + entry.frame.rect.top,
          width: entry.frame.rect.width,
          height: entry.frame.rect.height
        }
      : null,
    origin: entry ? { x: view.left + entry.frame.origin.x, y: view.top + entry.frame.origin.y } : null,
    bounds: {
      column: panelBounds.column || 0,
      row: panelBounds.row || 0,
      columns: panelBounds.columns,
      rows: panelBounds.rows
    },
    partIds: panel.parts.map((part) => part.id),
    floating: panel.floating === true,
    ...(panel.dock !== undefined ? { dock: panel.dock } : {}),
    pinned: isPinned,
    visible: entry !== undefined,
    ...(panel.owner !== undefined ? { owner: panel.owner } : {}),
    ...(kitId !== undefined ? { kit: kitId } : {})
  });

  const joins = entry ? computePanelJoins(panel.parts, debug) : undefined;
  for (const part of panel.parts) {
    const rect = entry
      ? computePartClientRect(view, entry, panelBounds, part, pitch, grid.length, joins?.get(part.id))
      : null;
    parts.push({
      id: part.id,
      panelId: panel.id,
      kind: part.kind,
      label: kindLabel(part.kind, presets),
      ...(kitId !== undefined ? { kit: kitId } : {}),
      cell: {
        column: part.cell.column || 0,
        row: part.cell.row || 0,
        columns: part.span.columns,
        rows: part.span.rows
      },
      rect,
      look: lookOf(part, grid.room(part.span)) ?? null,
      faceMode,
      floating: panel.floating === true,
      ...(panel.dock !== undefined ? { dock: panel.dock } : {}),
      pinned: isPinned,
      visible: entry !== undefined,
      selected: editing && selectedSet.has(part.id),
      carried: debug ? debug.isCarried(part.id) : false,
      ...(panel.owner !== undefined ? { owner: panel.owner } : {})
    });
  }
}

/** Computes fusion join flags for a panel's non-carried valid parts, matching `BoardPanel`. */
function computePanelJoins(parts: readonly Part[], debug: BoardDebugBridge | undefined) {
  const fusing = parts.filter((part) => !(debug?.isCarried(part.id) ?? false) && !part[partData]?.invalid);
  return partJoins(fusing, partGroup);
}

/**
 * Computes a visible part's client rectangle using `BoardPanel`'s exact inline geometry plus CSS `data-joins`
 * fusion extensions (1 px left/top margin+padding, 2 px right/bottom padding; see `LegoStudio.module.css`).
 */
function computePartClientRect(
  view: BoardViewMetrics,
  entry: VisiblePanelEntry,
  panelBounds: ReturnType<typeof partsBounds>,
  part: Part,
  pitch: number,
  length: (cells: number) => number,
  joins?: Joins
): LegoUiRect {
  const leftInset = joins?.left ? 1 : 0;
  const topInset = joins?.top ? 1 : 0;
  const rightOutset = joins?.right ? 2 : 0;
  const bottomOutset = joins?.bottom ? 2 : 0;
  return {
    left: view.left + entry.frame.origin.x + part.cell.column * pitch - leftInset,
    top: view.top + entry.frame.origin.y + part.cell.row * pitch - topInset,
    width: length(part.span.columns) + leftInset + rightOutset,
    height:
      partHeightPx(part, entry.panel, entry.frame.rect.height, panelBounds, pitch, partStretch) +
      topInset +
      bottomOutset
  };
}

/** Collects every open overlay in bottom-to-top stacking order, matching CSS z-index and browser top-layer modal order. */
function collectOverlays(
  host: LegoDebugHost,
  layout: BoardLayoutSnapshot,
  viewport: LegoUiRect
): LegoUiOverlay[] {
  const { debug, editing, overlayOrigin, drag } = layout;
  const overlays: LegoUiOverlay[] = [];
  const catalogTarget = host.catalog();
  const carrying = host.boardControls()?.carrying() === true;
  const boardLayer = debug?.layer();
  const uiContainer = boardLayer?.parentElement ?? document;
  const lifted = drag?.type === 'part' ? drag : undefined;
  const panelDrag = drag?.type === 'panel' ? drag : undefined;

  // 1. SelectionBar (inside .board, z-index 6)
  const selectedIds = debug ? [...debug.selection()] : [];
  if (editing && !debug?.band() && debug?.boardSelectionRect() && !drag && selectedIds.length > 0) {
    const barElement = boardLayer?.querySelector<HTMLElement>('[data-lego-overlay="selectionBar"]');
    overlays.push({
      name: 'selectionBar',
      kind: 'bar',
      rect: readElementRect(barElement),
      props: {
        selectedIds,
        looks: debug?.canChooseLooks() ?? false,
        dock: debug?.dockAction() ?? null,
        kept: debug?.flashKit() !== undefined
      }
    });
  }

  // 2. EditBar (z-index 930)
  const editBarPos = debug?.editBarPos();
  if (editing && catalogTarget === undefined && !drag && editBarPos) {
    const editBarSize = debug!.editBarSize();
    const fallbackRect: LegoUiRect = {
      left: overlayOrigin.x + editBarPos.x,
      top: overlayOrigin.y + editBarPos.y,
      width: editBarSize.width,
      height: editBarSize.height
    };
    overlays.push({
      name: 'editBar',
      kind: 'bar',
      rect: readElementRect(debug?.editBar()) ?? fallbackRect,
      props: { pos: { x: editBarPos.x, y: editBarPos.y } }
    });
  }

  // 3. SpawnMenu (z-index 940)
  const spawn = debug?.spawn();
  if (editing && spawn) {
    overlays.push({
      name: 'spawnMenu',
      kind: 'menu',
      rect: readSpawnMenuRect(uiContainer, spawn.at),
      props: {
        at: { x: spawn.at.x, y: spawn.at.y },
        hidden: carrying,
        held: spawn.held !== undefined
      }
    });
  }

  // 4. Popup / FileMenu (z-index 950)
  const openPopup = host.popup();
  if (openPopup) {
    const place = host.popupPlace();
    const width = host.popupSize.width ?? 0;
    const height = host.popupSize.height ?? 0;
    const fallbackRect: LegoUiRect | null =
      place && width > 0 && height > 0
        ? { left: overlayOrigin.x + place.x, top: overlayOrigin.y + place.y, width, height }
        : null;
    const rect = readElementRect(host.popupElement()) ?? fallbackRect;
    const spec = openPopup.popup;

    if (spec.kind === 'part' && spec.partKind === 'action:file') {
      overlays.push({
        name: 'fileMenu',
        kind: 'popup',
        rect,
        props: { popupKind: 'part', partKind: 'action:file' }
      });
    } else if (spec.kind === 'part') {
      overlays.push({
        name: 'popup',
        kind: 'popup',
        rect,
        props: { popupKind: 'part', partKind: spec.partKind }
      });
    } else if (spec.kind === 'looks') {
      overlays.push({
        name: 'popup',
        kind: 'popup',
        rect,
        props: { popupKind: 'looks', partId: spec.id }
      });
    } else {
      overlays.push({
        name: 'popup',
        kind: 'popup',
        rect,
        props: { popupKind: 'note', text: spec.text }
      });
    }
  }

  // 5. DiscardCapsule (z-index 955)
  const hasDiscard =
    ((editing || catalogTarget !== undefined || lifted?.fromBox) && lifted?.carried) ||
    (editing && panelDrag?.carried && !panelDrag.owned);
  if (hasDiscard) {
    overlays.push({
      name: 'discardCapsule',
      kind: 'bar',
      rect: readElementRect(debug?.discardZone()),
      props: { fromBox: lifted?.fromBox === true }
    });
  }

  // 6. Top-layer modal dialogs in actual open order (bottom-to-top).
  for (const modalName of orderedOpenModals(host)) {
    if (modalName === 'catalog' && catalogTarget !== undefined) {
      const dialog = queryDialog(uiContainer, 'Parts and Options');
      const fallbackRect = viewport.width > 0 && viewport.height > 0 ? viewport : null;
      overlays.push({
        name: 'catalog',
        kind: 'modal',
        rect: readElementRect(dialog) ?? fallbackRect,
        props: { target: catalogTarget, away: carrying }
      });
    } else if (modalName === 'abrViewer' && host.abrViewer() === 'open') {
      const dialog = queryDialog(uiContainer, 'ABR brush editor');
      overlays.push({
        name: 'abrViewer',
        kind: 'modal',
        rect: readElementRect(dialog) ?? centeredModalFallback(viewport),
        props: {}
      });
    } else if (modalName === 'brushStudio' && host.studioOpen()) {
      const dialog = queryDialog(uiContainer, 'Brush studio');
      const fallbackRect = viewport.width > 0 && viewport.height > 0 ? viewport : null;
      overlays.push({
        name: 'brushStudio',
        kind: 'modal',
        rect: readElementRect(dialog) ?? fallbackRect,
        props: {
          startOnPen: host.studioOnPen(),
          measuring: host.penMeasuring(),
          away: carrying
        }
      });
    }
  }

  return overlays;
}

/** Returns currently open modal names in bottom-to-top browser top-layer order. */
function orderedOpenModals(host: LegoDebugHost): LegoModalName[] {
  const isOpen = (name: LegoModalName): boolean => {
    if (name === 'catalog') {
      return host.catalog() !== undefined;
    }

    if (name === 'abrViewer') {
      return host.abrViewer() === 'open';
    }

    return host.studioOpen();
  };

  const ordered: LegoModalName[] = [];
  for (const name of host.modalOrder()) {
    if (isOpen(name) && !ordered.includes(name)) {
      ordered.push(name);
    }
  }

  for (const fallback of modalNames) {
    if (isOpen(fallback) && !ordered.includes(fallback)) {
      ordered.push(fallback);
    }
  }

  return ordered;
}

/**
 * Hit-tests client coordinate `point` against overlays, visible parts, visible panels, and the board viewport.
 * Uses `document.elementsFromPoint` when the DOM is laid out in a browser, falling back to geometry in jsdom.
 */
function performHitTest(host: LegoDebugHost, point: Point): LegoUiHitTestResult {
  if (!isValidPoint(point)) {
    const raw = point as { x?: unknown; y?: unknown } | null | undefined;
    return {
      hit: false,
      target: 'none',
      point: { x: typeof raw?.x === 'number' ? raw.x : NaN, y: typeof raw?.y === 'number' ? raw.y : NaN },
      local: null
    };
  }

  const layout = readBoardLayout(host);
  const viewport: LegoUiRect = {
    left: layout.view.left,
    top: layout.view.top,
    width: layout.view.width,
    height: layout.view.height
  };
  const overlays = collectOverlays(host, layout, viewport);

  const domResult = hitTestDomElements(host, layout, overlays, viewport, point);
  if (domResult !== undefined) {
    return domResult;
  }

  return hitTestGeometryFallback(host, layout, overlays, viewport, point);
}

/**
 * Browser DOM hit-test using `document.elementsFromPoint`, returning `undefined` when DOM layout is absent (jsdom).
 */
function hitTestDomElements(
  host: LegoDebugHost,
  layout: BoardLayoutSnapshot,
  overlays: readonly LegoUiOverlay[],
  viewport: LegoUiRect,
  point: Point
): LegoUiHitTestResult | undefined {
  if (typeof document === 'undefined' || typeof document.elementsFromPoint !== 'function') {
    return undefined;
  }

  const boardLayer = layout.debug?.layer();
  const boardRect = readElementRect(boardLayer);
  if (!boardLayer || !boardRect) {
    return undefined;
  }

  const studioRoot = boardLayer.parentElement ?? undefined;
  const elements = document.elementsFromPoint(point.x, point.y);

  for (const element of elements) {
    if (studioRoot && !studioRoot.contains(element)) {
      continue;
    }

    const overlayMatch = matchOverlayElement(element, studioRoot);
    if (overlayMatch) {
      const matched = overlays.find((candidate) => candidate.name === overlayMatch.name);
      if (matched && matched.props.away !== true && matched.props.hidden !== true) {
        const rect = matched.rect ?? readElementRect(overlayMatch.element) ?? viewport;
        return {
          hit: true,
          target: 'overlay',
          point: { x: point.x, y: point.y },
          local: { x: point.x - rect.left, y: point.y - rect.top },
          overlay: matched
        };
      }

      continue;
    }

    const partEl = element.closest<HTMLElement>('[data-part]');
    if (partEl && boardLayer.contains(partEl)) {
      const found = findVisiblePart(layout.visible, partEl.dataset.part);
      if (found) {
        const { entry, part } = found;
        const originClient = { x: layout.view.left + entry.frame.origin.x, y: layout.view.top + entry.frame.origin.y };
        const rect =
          readElementRect(partEl) ??
          computePartClientRect(
            layout.view,
            entry,
            partsBounds(entry.panel.parts),
            part,
            layout.pitch,
            host.grid.length,
            computePanelJoins(entry.panel.parts, layout.debug).get(part.id)
          );
        return {
          hit: true,
          target: 'part',
          point: { x: point.x, y: point.y },
          local: { x: point.x - rect.left, y: point.y - rect.top },
          cell: {
            column: Math.floor((point.x - originClient.x) / layout.pitch),
            row: Math.floor((point.y - originClient.y) / layout.pitch)
          },
          partId: part.id,
          panelId: entry.panel.id,
          kind: part.kind,
          rect
        };
      }
    }

    const panelEl = element.closest<HTMLElement>('[data-panel]');
    if (panelEl && boardLayer.contains(panelEl)) {
      const entry = layout.visible.find((candidate) => candidate.panel.id === panelEl.dataset.panel);
      if (entry) {
        const originClient = { x: layout.view.left + entry.frame.origin.x, y: layout.view.top + entry.frame.origin.y };
        const rect = readElementRect(panelEl) ?? {
          left: layout.view.left + entry.frame.rect.left,
          top: layout.view.top + entry.frame.rect.top,
          width: entry.frame.rect.width,
          height: entry.frame.rect.height
        };
        return {
          hit: true,
          target: 'panel',
          point: { x: point.x, y: point.y },
          local: { x: point.x - rect.left, y: point.y - rect.top },
          cell: {
            column: Math.floor((point.x - originClient.x) / layout.pitch),
            row: Math.floor((point.y - originClient.y) / layout.pitch)
          },
          panelId: entry.panel.id,
          rect
        };
      }
    }
  }

  if (insideRect(point, viewport)) {
    return {
      hit: true,
      target: 'board',
      point: { x: point.x, y: point.y },
      local: { x: point.x - viewport.left, y: point.y - viewport.top },
      rect: viewport
    };
  }

  return { hit: false, target: 'none', point: { x: point.x, y: point.y }, local: null };
}

/** Maps a DOM element inside `studioRoot` to its nearest enclosing LEGO overlay descriptor, if any. */
function matchOverlayElement(
  element: Element,
  studioRoot: HTMLElement | undefined
): { name: LegoUiOverlayType; element: Element } | undefined {
  const matched = element.closest(overlaySelector);
  if (!matched || (studioRoot && !studioRoot.contains(matched))) {
    return undefined;
  }

  const declared = matched.getAttribute('data-lego-overlay');
  if (declared && isOverlayType(declared)) {
    return { name: declared, element: matched };
  }

  if (matched.tagName === 'DIALOG') {
    const label = matched.getAttribute('aria-label');
    if (label === 'Brush studio') {
      return { name: 'brushStudio', element: matched };
    }

    if (label === 'ABR brush editor') {
      return { name: 'abrViewer', element: matched };
    }

    if (label === 'Parts and Options') {
      return { name: 'catalog', element: matched };
    }
  }

  return undefined;
}

/** Geometric hit-test fallback used in headless environments (jsdom) where DOM layout rects are zero. */
function hitTestGeometryFallback(
  host: LegoDebugHost,
  layout: BoardLayoutSnapshot,
  overlays: readonly LegoUiOverlay[],
  viewport: LegoUiRect,
  point: Point
): LegoUiHitTestResult {
  const { view, visible, pitch, drag } = layout;

  for (let index = overlays.length - 1; index >= 0; index -= 1) {
    const overlay = overlays[index]!;
    if (overlay.props.away === true || overlay.props.hidden === true) {
      continue;
    }

    if (overlay.rect && insideRect(point, overlay.rect)) {
      return {
        hit: true,
        target: 'overlay',
        point: { x: point.x, y: point.y },
        local: { x: point.x - overlay.rect.left, y: point.y - overlay.rect.top },
        overlay
      };
    }
  }

  const movingPanelId = drag?.type === 'panel' ? drag.panel : undefined;
  const ordered = orderPanelsTopFirst(visible, movingPanelId);

  for (const entry of ordered) {
    const panelBounds = partsBounds(entry.panel.parts);
    const joins = computePanelJoins(entry.panel.parts, layout.debug);
    const originClient = { x: view.left + entry.frame.origin.x, y: view.top + entry.frame.origin.y };

    for (let partIndex = entry.panel.parts.length - 1; partIndex >= 0; partIndex -= 1) {
      const part = entry.panel.parts[partIndex]!;
      const rect = computePartClientRect(view, entry, panelBounds, part, pitch, host.grid.length, joins.get(part.id));
      if (insideRect(point, rect)) {
        return {
          hit: true,
          target: 'part',
          point: { x: point.x, y: point.y },
          local: { x: point.x - rect.left, y: point.y - rect.top },
          cell: {
            column: Math.floor((point.x - originClient.x) / pitch),
            row: Math.floor((point.y - originClient.y) / pitch)
          },
          partId: part.id,
          panelId: entry.panel.id,
          kind: part.kind,
          rect
        };
      }
    }

    const panelRect: LegoUiRect = {
      left: view.left + entry.frame.rect.left,
      top: view.top + entry.frame.rect.top,
      width: entry.frame.rect.width,
      height: entry.frame.rect.height
    };
    if (insideRect(point, panelRect)) {
      return {
        hit: true,
        target: 'panel',
        point: { x: point.x, y: point.y },
        local: { x: point.x - panelRect.left, y: point.y - panelRect.top },
        cell: {
          column: Math.floor((point.x - originClient.x) / pitch),
          row: Math.floor((point.y - originClient.y) / pitch)
        },
        panelId: entry.panel.id,
        rect: panelRect
      };
    }
  }

  if (insideRect(point, viewport)) {
    return {
      hit: true,
      target: 'board',
      point: { x: point.x, y: point.y },
      local: { x: point.x - viewport.left, y: point.y - viewport.top },
      rect: viewport
    };
  }

  return { hit: false, target: 'none', point: { x: point.x, y: point.y }, local: null };
}

/**
 * Orders visible panels topmost-first for geometric fallback hit-testing, matching CSS z-index tiers in
 * `LegoStudio.module.css` (`.owned` = 5, `.panel[data-moving]` = 3, `.panel[data-floating]` = 2, regular = 0)
 * and reverse DOM paint order within the same tier.
 */
function orderPanelsTopFirst(
  visible: readonly VisiblePanelEntry[],
  movingPanelId: string | undefined
): VisiblePanelEntry[] {
  const panelTier = (panel: Panel): number => {
    if (panel.id === movingPanelId) {
      return 3;
    }

    if (panel.owner !== undefined) {
      return 5;
    }

    if (panel.floating) {
      return 2;
    }

    return 0;
  };

  return [...visible]
    .map((entry, index) => ({ entry, index, tier: panelTier(entry.panel) }))
    .sort((a, b) => (b.tier !== a.tier ? b.tier - a.tier : b.index - a.index))
    .map((item) => item.entry);
}

type ReadinessPredicate = () => boolean;

type ActionExecutionOutcome =
  | { ok: true; createdPartId?: string; createdPanelId?: string; waitForReady?: ReadinessPredicate }
  | { ok: false; error: LegoUiActionError };

/** Dispatches one `LegoUiAction` through the studio's existing operators, reducer, and host paths. */
async function executeAction(host: LegoDebugHost, action: LegoUiAction): Promise<ActionExecutionOutcome> {
  switch (action.type) {
    case 'openOverlay':
      return openOverlayAction(host, action);

    case 'closeOverlay':
      return closeOverlayAction(host, action);

    case 'setEditing': {
      if (typeof action.editing !== 'boolean') {
        return fail('invalid_action', '`setEditing` requires a boolean `editing` field.');
      }

      if (action.editing) {
        const outcome = await host.session.operators.dispatch('studio.editLayout', undefined, { source: 'debug' });
        if (outcome.status !== 'ok') {
          return fail('precondition_failed', `Could not enter edit mode (${outcome.status}).`);
        }
      } else {
        host.exitEdit();
      }

      return {
        ok: true,
        waitForReady: overlayReadyPredicate(host, 'editLayout', action.editing)
      };
    }

    case 'selectPart':
      return selectPartAction(host, action);

    case 'movePart':
      return movePartAction(host, action);

    case 'resizePart':
      return resizePartAction(host, action);

    case 'spawnPart':
      return spawnPartAction(host, action);

    case 'removePart':
      return removePartAction(host, action);

    case 'switchWorkspace':
      return switchWorkspaceAction(host, action);

    default:
      return fail('unknown_action', `Unknown UI action "${String((action as { type?: unknown }).type)}".`);
  }
}

async function openOverlayAction(
  host: LegoDebugHost,
  action: Extract<LegoUiAction, { type: 'openOverlay' }>
): Promise<ActionExecutionOutcome> {
  if (!isNonEmptyString(action.overlay)) {
    return fail('invalid_action', '`openOverlay` requires a non-empty string `overlay`.');
  }

  if (action.partId !== undefined && !isNonEmptyString(action.partId)) {
    return fail('invalid_action', '`partId` must be a non-empty string when provided.');
  }

  if (action.partKind !== undefined && !isNonEmptyString(action.partKind)) {
    return fail('invalid_action', '`partKind` must be a non-empty string when provided.');
  }

  if (action.at !== undefined && !isValidPoint(action.at)) {
    return fail('invalid_action', '`at` must be an object with finite numeric `x` and `y`.');
  }

  if (action.startOnPen !== undefined && typeof action.startOnPen !== 'boolean') {
    return fail('invalid_action', '`startOnPen` must be a boolean when provided.');
  }

  if (action.measure !== undefined && typeof action.measure !== 'boolean') {
    return fail('invalid_action', '`measure` must be a boolean when provided.');
  }

  switch (action.overlay) {
    case 'catalog': {
      const target = action.target ?? 'parts';
      if (target !== 'parts' && target !== 'interface') {
        return fail('invalid_action', `Invalid catalog target "${String(target)}". Expected "parts" or "interface".`);
      }

      if (target === 'interface') {
        const outcome = await host.session.operators.dispatch('studio.openOptions', undefined, { source: 'debug' });
        if (outcome.status !== 'ok') {
          return fail('precondition_failed', `Could not open Options catalog (${outcome.status}).`);
        }
      } else {
        host.openCatalog('parts');
      }

      return { ok: true, waitForReady: overlayReadyPredicate(host, 'catalog', true) };
    }

    case 'brushStudio': {
      const outcome =
        action.startOnPen || action.measure
          ? await host.session.operators.dispatch(
              'studio.openPen',
              { measure: Boolean(action.measure) },
              { source: 'debug' }
            )
          : await host.session.operators.dispatch('studio.openBrushEditor', undefined, { source: 'debug' });
      if (outcome.status !== 'ok') {
        return fail('precondition_failed', `Could not open Brush studio (${outcome.status}).`);
      }

      return { ok: true, waitForReady: overlayReadyPredicate(host, 'brushStudio', true) };
    }

    case 'abrViewer': {
      const outcome = await host.session.operators.dispatch('studio.openAbrViewer', undefined, { source: 'debug' });
      if (outcome.status !== 'ok') {
        return fail('precondition_failed', `Could not open ABR viewer (${outcome.status}).`);
      }

      return { ok: true, waitForReady: overlayReadyPredicate(host, 'abrViewer', true) };
    }

    case 'editLayout': {
      const outcome = await host.session.operators.dispatch('studio.editLayout', undefined, { source: 'debug' });
      if (outcome.status !== 'ok') {
        return fail('precondition_failed', `Could not enter edit mode (${outcome.status}).`);
      }

      return { ok: true, waitForReady: overlayReadyPredicate(host, 'editLayout', true) };
    }

    case 'fileMenu': {
      if (host.editing()) {
        return fail('precondition_failed', 'File menu cannot be opened while editing layout.');
      }

      const resolved = resolveVisiblePartForPopup(host, 'action:file', action.partId);
      if (!resolved.ok) {
        return resolved;
      }

      host.setPopup({ popup: { kind: 'part', partKind: 'action:file' }, rect: resolved.anchor });
      return { ok: true, waitForReady: overlayReadyPredicate(host, 'fileMenu', true) };
    }

    case 'popup': {
      if (action.partKind !== undefined) {
        const definition = partDefinition(action.partKind);
        if (!definition) {
          return fail('unknown_kind', `Unknown part kind "${action.partKind}".`);
        }

        if (!definition.hasPopup) {
          return fail('precondition_failed', `Part kind "${action.partKind}" does not have a popup.`);
        }

        if (host.editing()) {
          return fail('precondition_failed', 'Part popups cannot be opened while editing layout.');
        }

        const resolved = resolveVisiblePartForPopup(host, action.partKind, action.partId);
        if (!resolved.ok) {
          return resolved;
        }

        host.setPopup({ popup: { kind: 'part', partKind: action.partKind }, rect: resolved.anchor });
        return { ok: true, waitForReady: overlayReadyPredicate(host, 'popup', true) };
      }

      if (action.partId !== undefined) {
        const found = findPart(host.workspaces.board.latest(), action.partId);
        if (!found) {
          return fail('unknown_part', `Unknown part "${action.partId}".`);
        }

        if (!host.editing()) {
          return fail('precondition_failed', 'Look chooser requires edit mode with the part selected.');
        }

        const debug = host.boardControls()?.debug;
        if (!debug) {
          return fail('precondition_failed', 'Board controls are not mounted.');
        }

        if (debug.isBusy()) {
          return fail('busy', 'Cannot open look chooser while a board gesture is active.');
        }

        if (debug.sizable()?.part.id !== action.partId) {
          return fail(
            'precondition_failed',
            `Part "${action.partId}" must be the single selected part to open its look chooser.`
          );
        }

        if (!debug.canChooseLooks()) {
          return fail('precondition_failed', `Part "${action.partId}" (${found.part.kind}) has no look chooser.`);
        }

        if (!debug.openLooksPopup()) {
          return fail('precondition_failed', `Could not open look chooser for part "${action.partId}".`);
        }

        return { ok: true, waitForReady: overlayReadyPredicate(host, 'popup', true) };
      }

      return fail('invalid_action', 'Opening `popup` requires `partKind` or a selected look-capable `partId`.');
    }

    case 'spawnMenu': {
      if (!host.editing()) {
        return fail('precondition_failed', 'Spawn menu requires edit mode. Enter edit mode first.');
      }

      const debug = host.boardControls()?.debug;
      if (!debug) {
        return fail('precondition_failed', 'Board controls are not mounted.');
      }

      if (debug.isBusy()) {
        return fail('busy', 'Cannot open spawn menu while a board gesture is active.');
      }

      const area = debug.boardSafeArea();
      const view = debug.view();
      const point = action.at ?? { x: view.left + area.left + area.width / 2, y: view.top + area.top + area.height / 2 };
      const viewport: LegoUiRect = { left: view.left, top: view.top, width: view.width, height: view.height };
      if (viewport.width > 0 && viewport.height > 0 && !insideRect(point, viewport)) {
        return fail('precondition_failed', 'Spawn menu point lies outside the board viewport.');
      }

      const opened = dispatchChecked(debug, { type: 'open-spawn-menu', point });
      if (!opened.handled) {
        return fail('precondition_failed', 'Board interaction refused to open the spawn menu.');
      }

      return { ok: true, waitForReady: overlayReadyPredicate(host, 'spawnMenu', true) };
    }

    case 'swatchPanel': {
      if (!action.partId) {
        return fail('invalid_action', 'Opening `swatchPanel` requires a non-empty `partId`.');
      }

      const board = host.workspaces.board.latest();
      const found = findPart(board, action.partId);
      if (!found) {
        return fail('unknown_part', `Unknown part "${action.partId}".`);
      }

      const hasOwnedPanel = ownedPanel(board, action.partId) !== undefined;
      const supportsOwned = hasOwnedPanel || partDefinition(found.part.kind)?.owned !== undefined;
      if (!supportsOwned || found.part[partData]?.invalid) {
        return fail('precondition_failed', `Part "${action.partId}" (${found.part.kind}) does not own a swatch panel.`);
      }

      const layout = readBoardLayout(host);
      if (!findVisiblePart(layout.visible, action.partId)) {
        return fail('precondition_failed', `Part "${action.partId}" is not currently visible.`);
      }

      if (!host.editing() && !hasOwnedPanel) {
        return fail('precondition_failed', `Part "${action.partId}" has no owned panel to open outside edit mode.`);
      }

      host.setOpenPanel(action.partId);
      return { ok: true, waitForReady: overlayReadyPredicate(host, 'swatchPanel', true, action.partId) };
    }

    default:
      return fail('unknown_overlay', `Unknown overlay "${String(action.overlay)}".`);
  }
}

function closeOverlayAction(
  host: LegoDebugHost,
  action: Extract<LegoUiAction, { type: 'closeOverlay' }>
): ActionExecutionOutcome {
  if (action.overlay !== undefined && !isNonEmptyString(action.overlay)) {
    return fail('invalid_action', '`closeOverlay` requires a non-empty string `overlay` when provided.');
  }

  const overlay = action.overlay;
  if (overlay === undefined) {
    const topmost = resolveTopmostOverlay(host);
    if (!topmost) {
      return { ok: true };
    }

    return closeNamedOverlay(host, topmost);
  }

  return closeNamedOverlay(host, overlay);
}

/** Identifies the actual topmost open overlay or mode in browser stacking order. */
function resolveTopmostOverlay(host: LegoDebugHost): LegoUiOverlayName | undefined {
  const topModal = orderedOpenModals(host).at(-1);
  if (topModal) {
    return topModal;
  }

  const currentPopup = host.popup()?.popup;
  if (currentPopup) {
    return currentPopup.kind === 'part' && currentPopup.partKind === 'action:file' ? 'fileMenu' : 'popup';
  }

  const debug = host.boardControls()?.debug;
  if (host.editing() && debug?.spawn()) {
    return 'spawnMenu';
  }

  if (host.openPanel() !== undefined) {
    return 'swatchPanel';
  }

  if (host.editing()) {
    return 'editLayout';
  }

  return undefined;
}

function closeNamedOverlay(host: LegoDebugHost, overlay: LegoUiOverlayName): ActionExecutionOutcome {
  switch (overlay) {
    case 'catalog':
      host.closeCatalog();
      return { ok: true, waitForReady: overlayReadyPredicate(host, 'catalog', false) };

    case 'brushStudio':
      host.closeStudio();
      return { ok: true, waitForReady: overlayReadyPredicate(host, 'brushStudio', false) };

    case 'abrViewer':
      if (host.abrViewer() === 'open') {
        host.closeAbrViewer();
      }

      return { ok: true, waitForReady: overlayReadyPredicate(host, 'abrViewer', false) };

    case 'fileMenu': {
      const current = host.popup()?.popup;
      if (current?.kind === 'part' && current.partKind === 'action:file') {
        host.setPopup(undefined);
      }

      return { ok: true, waitForReady: overlayReadyPredicate(host, 'fileMenu', false) };
    }

    case 'popup':
      host.setPopup(undefined);
      return { ok: true, waitForReady: overlayReadyPredicate(host, 'popup', false) };

    case 'spawnMenu':
      host.boardControls()?.debug?.dispatch({ type: 'close-spawn-menu' });
      return { ok: true, waitForReady: overlayReadyPredicate(host, 'spawnMenu', false) };

    case 'swatchPanel':
      host.setOpenPanel(undefined);
      return { ok: true, waitForReady: overlayReadyPredicate(host, 'swatchPanel', false) };

    case 'editLayout':
      host.exitEdit();
      return { ok: true, waitForReady: overlayReadyPredicate(host, 'editLayout', false) };

    default:
      return fail('unknown_overlay', `Unknown overlay "${String(overlay)}".`);
  }
}

function selectPartAction(
  host: LegoDebugHost,
  action: Extract<LegoUiAction, { type: 'selectPart' }>
): ActionExecutionOutcome {
  let rawIds: readonly string[];
  if (action.partIds !== undefined) {
    if (!Array.isArray(action.partIds) || !action.partIds.every(isNonEmptyString)) {
      return fail('invalid_action', '`selectPart` `partIds` must be an array of non-empty strings.');
    }

    rawIds = action.partIds;
  } else if (action.partId === null) {
    rawIds = [];
  } else if (isNonEmptyString(action.partId)) {
    rawIds = [action.partId];
  } else {
    return fail('invalid_action', '`selectPart` requires a non-empty string `partId`, `null`, or string[] `partIds`.');
  }

  const idle = requireIdleBoard(host, 'select parts');
  if (!idle.ok) {
    return idle;
  }

  if (!host.editing()) {
    return fail('precondition_failed', 'Cannot select parts outside edit mode. Enter edit mode first.');
  }

  const debug = idle.debug;
  const ids = [...new Set(rawIds)];
  if (ids.length === 0) {
    debug.setSelected(new Set<string>());
    return { ok: true };
  }

  const board = host.workspaces.board.latest();
  const visible = debug.visible();
  for (const id of ids) {
    if (!findPart(board, id)) {
      return fail('unknown_part', `Unknown part "${id}".`);
    }

    if (!findVisiblePart(visible, id)) {
      return fail('precondition_failed', `Part "${id}" is not currently visible.`);
    }
  }

  // Single-part selection routes through the board reducer's exact press-part + pointer-up tap sequence.
  if (ids.length === 1) {
    const id = ids[0]!;
    const found = findVisiblePart(visible, id)!;
    const { entry, part } = found;
    const view = debug.view();
    const pitch = host.grid.pitch();
    const joins = computePanelJoins(entry.panel.parts, debug);
    const rect = computePartClientRect(
      view,
      entry,
      partsBounds(entry.panel.parts),
      part,
      pitch,
      host.grid.length,
      joins.get(part.id)
    );
    const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };

    const pressed = dispatchChecked(debug, {
      type: 'press-part',
      pointer: debugPointerId,
      point: center,
      panel: entry.panel,
      part,
      origin: entry.frame.origin,
      elementRect: rect
    });
    if (!pressed.handled || pressed.state.drag?.pointer !== debugPointerId) {
      return fail('precondition_failed', `Selection press for "${id}" was refused by the board interaction.`);
    }

    const released = dispatchChecked(debug, {
      type: 'pointer-up',
      pointer: debugPointerId,
      point: center
    });
    if (!released.handled) {
      dispatchChecked(debug, { type: 'escape' });
      return fail('precondition_failed', `Selection release for "${id}" was refused by the board interaction.`);
    }

    return { ok: true };
  }

  debug.setSelected(new Set(ids));
  return { ok: true };
}

function movePartAction(
  host: LegoDebugHost,
  action: Extract<LegoUiAction, { type: 'movePart' }>
): ActionExecutionOutcome {
  if (!isNonEmptyString(action.partId)) {
    return fail('invalid_action', '`movePart` requires a non-empty string `partId`.');
  }

  if (!isValidCell(action.cell)) {
    return fail('invalid_action', '`movePart` requires integer `cell.column` and `cell.row`.');
  }

  if (action.panelId !== undefined && !isNonEmptyString(action.panelId)) {
    return fail('invalid_action', '`panelId` must be a non-empty string when provided.');
  }

  if (action.span !== undefined && !isValidSpan(action.span)) {
    return fail('invalid_action', `\`span\` must have integer \`columns\` and \`rows\` between 1 and ${maxSpan}.`);
  }

  const idle = requireIdleBoard(host, 'move parts');
  if (!idle.ok) {
    return idle;
  }

  const debug = idle.debug;
  const board = host.workspaces.board.latest();
  const found = findPart(board, action.partId);
  if (!found) {
    return fail('unknown_part', `Unknown part "${action.partId}".`);
  }

  const targetPanelId = action.panelId ?? found.panel.id;
  if (!board.panels.some((panel) => panel.id === targetPanelId)) {
    return fail('unknown_panel', `Unknown panel "${targetPanelId}".`);
  }

  if (!host.editing()) {
    return fail('precondition_failed', 'Cannot move parts outside edit mode. Enter edit mode first.');
  }

  const visible = debug.visible();
  const source = findVisiblePart(visible, action.partId);
  if (!source) {
    return fail('precondition_failed', `Part "${action.partId}" is not currently visible.`);
  }

  const targetEntry = visible.find((entry) => entry.panel.id === targetPanelId);
  if (!targetEntry) {
    return fail('precondition_failed', `Target panel "${targetPanelId}" is not currently visible.`);
  }

  const selected = debug.selection();
  if (selected.size > 1 && selected.has(action.partId)) {
    return fail(
      'precondition_failed',
      `Part "${action.partId}" belongs to a multi-part selection; clear selection before moving a single part.`
    );
  }

  const sameSpot =
    targetPanelId === source.entry.panel.id &&
    action.cell.column === source.part.cell.column &&
    action.cell.row === source.part.cell.row;

  if (!sameSpot) {
    const view = debug.view();
    const cellSize = host.grid.cell();
    const pitch = host.grid.pitch();
    const joins = computePanelJoins(source.entry.panel.parts, debug);
    const partRect = computePartClientRect(
      view,
      source.entry,
      partsBounds(source.entry.panel.parts),
      source.part,
      pitch,
      host.grid.length,
      joins.get(source.part.id)
    );
    const startPoint: Point = {
      x: partRect.left + Math.min(cellSize / 2, partRect.width / 2),
      y: partRect.top + Math.min(cellSize / 2, partRect.height / 2)
    };

    // Route movement through the reducer's exact press-part -> pointer-move -> dwell-timeout -> pointer-up path.
    const pressed = dispatchChecked(debug, {
      type: 'press-part',
      pointer: debugPointerId,
      point: startPoint,
      panel: source.entry.panel,
      part: source.part,
      origin: source.entry.frame.origin,
      elementRect: partRect
    });
    const startedDrag = pressed.state.drag;
    if (!pressed.handled || !startedDrag || startedDrag.pointer !== debugPointerId) {
      return fail('precondition_failed', `Move press for "${action.partId}" was refused by the board interaction.`);
    }

    if (startedDrag.type !== 'part' && startedDrag.type !== 'panel') {
      dispatchChecked(debug, { type: 'escape' });
      return fail('precondition_failed', `Unexpected drag mode "${startedDrag.type}" for moving "${action.partId}".`);
    }

    const targetOrigin = startedDrag.pinned.get(targetPanelId) ?? targetEntry.frame.origin;
    const dropPoint: Point = {
      x: view.left + targetOrigin.x + action.cell.column * pitch + startedDrag.grab.x,
      y: view.top + targetOrigin.y + action.cell.row * pitch + startedDrag.grab.y
    };

    if (Math.hypot(dropPoint.x - startPoint.x, dropPoint.y - startPoint.y) < tapDistance) {
      dispatchChecked(debug, { type: 'escape' });
      return fail(
        'precondition_failed',
        `Destination (${action.cell.column}, ${action.cell.row}) on "${targetPanelId}" overlaps the start point within tap distance.`
      );
    }

    const moved = dispatchChecked(debug, {
      type: 'pointer-move',
      pointer: debugPointerId,
      point: dropPoint
    });
    const settledStep = completeDwellIfPending(debug, moved);
    const activeDrag = settledStep.state.drag;

    if (activeDrag?.type === 'panel') {
      if (targetPanelId === source.entry.panel.id) {
        dispatchChecked(debug, { type: 'escape' });
        return fail(
          'precondition_failed',
          `Cannot move single-part panel "${source.entry.panel.id}" to another cell within itself.`
        );
      }

      if (activeDrag.joined?.targetId !== targetPanelId) {
        dispatchChecked(debug, { type: 'escape' });
        return fail(
          'precondition_failed',
          `Panel "${source.entry.panel.id}" cannot join target panel "${targetPanelId}" at (${action.cell.column}, ${action.cell.row}).`
        );
      }
    } else if (activeDrag?.type === 'part') {
      const preview = debug.shown();
      if (findPart(preview, action.partId)?.panel.id !== targetPanelId) {
        dispatchChecked(debug, { type: 'escape' });
        return fail(
          'precondition_failed',
          `Destination cell (${action.cell.column}, ${action.cell.row}) on panel "${targetPanelId}" is unreachable.`
        );
      }
    } else {
      dispatchChecked(debug, { type: 'escape' });
      return fail('precondition_failed', `Drag for "${action.partId}" did not stay active.`);
    }

    const released = dispatchChecked(debug, {
      type: 'pointer-up',
      pointer: debugPointerId,
      point: dropPoint
    });
    if (!released.handled) {
      dispatchChecked(debug, { type: 'escape' });
      return fail('precondition_failed', `Move release for "${action.partId}" was refused by the board interaction.`);
    }
  }

  if (action.span !== undefined) {
    const afterMove = findPart(host.workspaces.board.latest(), action.partId);
    if (
      afterMove &&
      (afterMove.part.span.columns !== action.span.columns || afterMove.part.span.rows !== action.span.rows)
    ) {
      const selectedResult = selectPartAction(host, { type: 'selectPart', partId: action.partId });
      if (!selectedResult.ok) {
        return selectedResult;
      }

      return resizePartAction(host, { type: 'resizePart', partId: action.partId, span: action.span });
    }
  }

  return { ok: true };
}

function resizePartAction(
  host: LegoDebugHost,
  action: Extract<LegoUiAction, { type: 'resizePart' }>
): ActionExecutionOutcome {
  if (!isNonEmptyString(action.partId)) {
    return fail('invalid_action', '`resizePart` requires a non-empty string `partId`.');
  }

  if (!isValidSpan(action.span)) {
    return fail('invalid_action', `\`resizePart\` requires integer \`columns\` and \`rows\` between 1 and ${maxSpan}.`);
  }

  const idle = requireIdleBoard(host, 'resize parts');
  if (!idle.ok) {
    return idle;
  }

  const debug = idle.debug;
  const board = host.workspaces.board.latest();
  const found = findPart(board, action.partId);
  if (!found) {
    return fail('unknown_part', `Unknown part "${action.partId}".`);
  }

  if (!host.editing()) {
    return fail('precondition_failed', 'Cannot resize parts outside edit mode. Enter edit mode first.');
  }

  // Enforce the exact UI eligibility of `BoardPanel`'s corner resize handle: single selected visible part.
  const sizable = debug.sizable();
  if (!sizable || sizable.part.id !== action.partId) {
    return fail(
      'precondition_failed',
      `Part "${action.partId}" has no resize handle; select it alone in edit mode first.`
    );
  }

  const visiblePart = findVisiblePart(debug.visible(), action.partId);
  if (!visiblePart) {
    return fail('precondition_failed', `Part "${action.partId}" is not currently visible.`);
  }

  const pitch = host.grid.pitch();
  const startSpan = visiblePart.part.span;

  const started = dispatchChecked(debug, {
    type: 'start-resize',
    pointer: debugPointerId,
    point: { x: 0, y: 0 },
    panel: visiblePart.entry.panel.id,
    id: action.partId,
    span: startSpan
  });
  if (!started.handled || started.state.drag?.pointer !== debugPointerId) {
    return fail('precondition_failed', `Resize press for "${action.partId}" was refused by the board interaction.`);
  }

  const released = dispatchChecked(debug, {
    type: 'pointer-up',
    pointer: debugPointerId,
    point: {
      x: (action.span.columns - startSpan.columns) * pitch,
      y: (action.span.rows - startSpan.rows) * pitch
    }
  });
  if (!released.handled) {
    dispatchChecked(debug, { type: 'escape' });
    return fail('precondition_failed', `Resize release for "${action.partId}" was refused by the board interaction.`);
  }

  return { ok: true };
}

function spawnPartAction(
  host: LegoDebugHost,
  action: Extract<LegoUiAction, { type: 'spawnPart' }>
): ActionExecutionOutcome {
  if (!isNonEmptyString(action.kind)) {
    return fail('invalid_action', '`spawnPart` requires a non-empty string `kind`.');
  }

  if (action.span !== undefined && !isValidSpan(action.span)) {
    return fail('invalid_action', `\`span\` must have integer \`columns\` and \`rows\` between 1 and ${maxSpan}.`);
  }

  if (action.panelId !== undefined && !isNonEmptyString(action.panelId)) {
    return fail('invalid_action', '`panelId` must be a non-empty string when provided.');
  }

  if (action.cell !== undefined && !isValidCell(action.cell)) {
    return fail('invalid_action', '`cell` must have integer `column` and `row`.');
  }

  if (action.kind !== 'floating' && !partDefinition(action.kind)) {
    return fail('unknown_kind', `Unknown part kind "${action.kind}".`);
  }

  const span = action.span ?? partDefaultSpan(action.kind);
  if (!isValidSpan(span)) {
    return fail('invalid_action', `\`span\` must have integer \`columns\` and \`rows\` between 1 and ${maxSpan}.`);
  }

  const idle = requireIdleBoard(host, 'spawn parts');
  if (!idle.ok) {
    return idle;
  }

  const debug = idle.debug;
  const board = host.workspaces.board.latest();
  const visible = debug.visible();
  const view = debug.view();
  const area = debug.boardSafeArea();
  const cellSize = host.grid.cell();
  const pitch = host.grid.pitch();
  const fullWidth = span.columns * pitch - cellGap;
  const fullHeight = span.rows * pitch - cellGap;
  const grab = { x: cellSize / 2, y: cellSize / 2 };

  if (action.panelId !== undefined) {
    if (!board.panels.some((panel) => panel.id === action.panelId)) {
      return fail('unknown_panel', `Unknown panel "${action.panelId}".`);
    }

    const targetEntry = visible.find((entry) => entry.panel.id === action.panelId);
    if (!targetEntry) {
      return fail('precondition_failed', `Target panel "${action.panelId}" is not currently visible.`);
    }

    const wanted = action.cell ?? { column: 0, row: 0 };
    const initialDrop: Point = {
      x: view.left + targetEntry.frame.origin.x + wanted.column * pitch + grab.x,
      y: view.top + targetEntry.frame.origin.y + wanted.row * pitch + grab.y
    };
    const startPoint = pointAwayFrom(initialDrop, view);
    const elementRect: Rect = {
      left: startPoint.x - grab.x,
      top: startPoint.y - grab.y,
      width: fullWidth,
      height: fullHeight
    };

    const started = dispatchChecked(debug, {
      type: 'start-new-part',
      pointer: debugPointerId,
      point: startPoint,
      kind: action.kind,
      span,
      elementRect
    });
    const startedDrag = started.state.drag;
    if (!started.handled || startedDrag?.type !== 'part' || startedDrag.pointer !== debugPointerId) {
      return fail('precondition_failed', `Spawn press for "${action.kind}" was refused by the board interaction.`);
    }

    const targetOrigin = startedDrag.pinned.get(action.panelId) ?? targetEntry.frame.origin;
    const dropPoint: Point = {
      x: view.left + targetOrigin.x + wanted.column * pitch + startedDrag.grab.x,
      y: view.top + targetOrigin.y + wanted.row * pitch + startedDrag.grab.y
    };

    const moved = dispatchChecked(debug, {
      type: 'pointer-move',
      pointer: debugPointerId,
      point: dropPoint
    });
    completeDwellIfPending(debug, moved);

    const preview = debug.shown();
    if (action.kind === 'floating' || findPart(preview, startedDrag.id)?.panel.id !== action.panelId) {
      dispatchChecked(debug, { type: 'escape' });
      return fail(
        'precondition_failed',
        `Cannot spawn "${action.kind}" onto panel "${action.panelId}" at (${wanted.column}, ${wanted.row}).`
      );
    }

    const released = dispatchChecked(debug, {
      type: 'pointer-up',
      pointer: debugPointerId,
      point: dropPoint
    });
    if (!released.handled) {
      dispatchChecked(debug, { type: 'escape' });
      return fail('precondition_failed', `Spawn release for "${action.kind}" was refused by the board interaction.`);
    }

    return { ok: true, createdPartId: startedDrag.id, createdPanelId: action.panelId };
  }

  // Spawn onto a new panel using `freeSpot` clear of other panels' halos, routed through `start-new-part`.
  const haloMargin = Math.max(16, Math.ceil(pitch / 2) + panelPadding + 2);
  const at = freeSpot(pitch, board, view, span, haloMargin, partStretch);
  let dropPoint: Point = {
    x: view.left + at.x * view.width + grab.x,
    y: view.top + at.y * view.height + grab.y
  };
  const startPoint = pointAwayFrom(dropPoint, view);
  const elementRect: Rect = {
    left: startPoint.x - grab.x,
    top: startPoint.y - grab.y,
    width: fullWidth,
    height: fullHeight
  };

  const started = dispatchChecked(debug, {
    type: 'start-new-part',
    pointer: debugPointerId,
    point: startPoint,
    kind: action.kind,
    span,
    elementRect
  });
  const startedDrag = started.state.drag;
  if (!started.handled || startedDrag?.type !== 'part' || startedDrag.pointer !== debugPointerId) {
    return fail('precondition_failed', `Spawn press for "${action.kind}" was refused by the board interaction.`);
  }

  dropPoint = {
    x: view.left + at.x * view.width + startedDrag.grab.x,
    y: view.top + at.y * view.height + startedDrag.grab.y
  };
  dispatchChecked(debug, { type: 'pointer-move', pointer: debugPointerId, point: dropPoint });

  const isFloating = action.kind === 'floating';
  const placedInPreview = () =>
    isFloating
      ? debug.shown().panels.some((panel) => panel.id === startedDrag.newPanel && panel.floating === true)
      : findPart(debug.shown(), startedDrag.id) !== undefined;

  // If `freeSpot` happened to sit under the top discard capsule, nudge below it before releasing.
  if (!placedInPreview()) {
    dropPoint = {
      x: view.left + area.left + area.width / 2,
      y: view.top + Math.max(area.top + 88, area.height / 2)
    };
    dispatchChecked(debug, { type: 'pointer-move', pointer: debugPointerId, point: dropPoint });
  }

  if (!placedInPreview()) {
    dispatchChecked(debug, { type: 'escape' });
    return fail('precondition_failed', `Could not place new "${action.kind}" on the board.`);
  }

  const released = dispatchChecked(debug, {
    type: 'pointer-up',
    pointer: debugPointerId,
    point: dropPoint
  });
  if (!released.handled) {
    dispatchChecked(debug, { type: 'escape' });
    return fail('precondition_failed', `Spawn release for "${action.kind}" was refused by the board interaction.`);
  }

  if (isFloating) {
    return { ok: true, createdPanelId: startedDrag.newPanel };
  }

  const landed = findPart(host.workspaces.board.latest(), startedDrag.id);
  return { ok: true, createdPartId: startedDrag.id, createdPanelId: landed?.panel.id ?? startedDrag.newPanel };
}

function removePartAction(
  host: LegoDebugHost,
  action: Extract<LegoUiAction, { type: 'removePart' }>
): ActionExecutionOutcome {
  if (!isNonEmptyString(action.partId)) {
    return fail('invalid_action', '`removePart` requires a non-empty string `partId`.');
  }

  const idle = requireIdleBoard(host, 'remove parts');
  if (!idle.ok) {
    return idle;
  }

  const debug = idle.debug;
  const board = host.workspaces.board.latest();
  if (!findPart(board, action.partId)) {
    return fail('unknown_part', `Unknown part "${action.partId}".`);
  }

  if (!host.editing()) {
    return fail('precondition_failed', 'Cannot remove parts outside edit mode. Enter edit mode first.');
  }

  if (!findVisiblePart(debug.visible(), action.partId)) {
    return fail('precondition_failed', `Part "${action.partId}" is not currently visible.`);
  }

  const next = putAwaySelectedBoard(board, new Set([action.partId]));
  host.workspaces.board.set(next);

  const selected = debug.selection();
  if (selected.has(action.partId)) {
    const remaining = new Set(selected);
    remaining.delete(action.partId);
    debug.setSelected(remaining);
  }

  const openOwner = host.openPanel();
  if (openOwner !== undefined && !openChain(next, openOwner).has(openOwner)) {
    host.setOpenPanel(undefined);
  }

  return { ok: true };
}

async function switchWorkspaceAction(
  host: LegoDebugHost,
  action: Extract<LegoUiAction, { type: 'switchWorkspace' }>
): Promise<ActionExecutionOutcome> {
  if (!isNonEmptyString(action.workspaceId)) {
    return fail('invalid_action', '`switchWorkspace` requires a non-empty string `workspaceId`.');
  }

  if (!host.workspaces.list.some((entry) => entry.id === action.workspaceId)) {
    return fail('unknown_workspace', `Unknown workspace "${action.workspaceId}".`);
  }

  const outcome = await host.session.operators.dispatch(
    'workspace.switch',
    { id: action.workspaceId },
    { source: 'debug' }
  );
  if (outcome.status !== 'ok') {
    return fail('precondition_failed', `Could not switch workspace (${outcome.status}).`);
  }

  return { ok: true };
}

/** Verifies that board controls are mounted and no pointer drag, long press, or Edit bar drag owns the board. */
function requireIdleBoard(
  host: LegoDebugHost,
  verb: string
): { ok: true; debug: BoardDebugBridge } | { ok: false; error: LegoUiActionError } {
  const debug = host.boardControls()?.debug;
  if (!debug) {
    return fail('precondition_failed', 'Board controls are not mounted.');
  }

  if (debug.isBusy()) {
    return fail('busy', `Cannot ${verb} while another board gesture is active.`);
  }

  return { ok: true, debug };
}

function dispatchChecked(debug: BoardDebugBridge, event: BoardInteractionEvent): BoardInteractionResult {
  return flush(() => debug.dispatch(event));
}

/** Advances a reducer-armed join or reorder dwell timer synchronously so programmatic drags obey dwell rules. */
function completeDwellIfPending(debug: BoardDebugBridge, result: BoardInteractionResult): BoardInteractionResult {
  let current = result;
  for (let steps = 0; steps < 2 && current.state.pending; steps += 1) {
    current = dispatchChecked(debug, { type: 'dwell-timeout', key: current.state.pending.key });
  }

  return current;
}

/** Picks a drag start coordinate safely beyond `tapDistance` from `target`. */
function pointAwayFrom(target: Point, view: BoardViewMetrics): Point {
  const offset = tapDistance + 24;
  return {
    x: target.x - offset >= view.left ? target.x - offset : target.x + offset,
    y: target.y
  };
}

/** Finds a currently visible part on the board matching `partKind` (and optional `partId`) and resolves its anchor rect. */
function resolveVisiblePartForPopup(
  host: LegoDebugHost,
  partKind: string,
  partId?: string
): { ok: true; anchor: DOMRect } | { ok: false; error: LegoUiActionError } {
  const layout = readBoardLayout(host);
  const board = host.workspaces.board.latest();

  if (partId !== undefined) {
    const found = findPart(board, partId);
    if (!found) {
      return fail('unknown_part', `Unknown part "${partId}".`);
    }

    if (found.part.kind !== partKind) {
      return fail('precondition_failed', `Part "${partId}" is "${found.part.kind}", not "${partKind}".`);
    }

    const visible = findVisiblePart(layout.visible, partId);
    if (!visible) {
      return fail('precondition_failed', `Part "${partId}" is not currently visible.`);
    }

    return { ok: true, anchor: visiblePartAnchorRect(host, layout, visible) };
  }

  for (const entry of layout.visible) {
    const part = entry.panel.parts.find((candidate) => candidate.kind === partKind && !candidate[partData]?.invalid);
    if (part) {
      return { ok: true, anchor: visiblePartAnchorRect(host, layout, { entry, part }) };
    }
  }

  return fail('precondition_failed', `No visible "${partKind}" part is on the board.`);
}

function visiblePartAnchorRect(
  host: LegoDebugHost,
  layout: BoardLayoutSnapshot,
  found: { entry: VisiblePanelEntry; part: Part }
): DOMRect {
  const boardLayer = layout.debug?.layer();
  const element = boardLayer?.querySelector<HTMLElement>(`[data-part="${CSS.escape(found.part.id)}"]`);
  const domRect = readElementRect(element);
  if (domRect) {
    return toDomRect(domRect);
  }

  const joins = computePanelJoins(found.entry.panel.parts, layout.debug);
  return toDomRect(
    computePartClientRect(
      layout.view,
      found.entry,
      partsBounds(found.entry.panel.parts),
      found.part,
      layout.pitch,
      host.grid.length,
      joins.get(found.part.id)
    )
  );
}

function findVisiblePart(
  visible: readonly VisiblePanelEntry[],
  partId: string | undefined
): { entry: VisiblePanelEntry; part: Part } | undefined {
  if (!partId) {
    return undefined;
  }

  for (const entry of visible) {
    const part = entry.panel.parts.find((candidate) => candidate.id === partId);
    if (part) {
      return { entry, part };
    }
  }

  return undefined;
}

/** Flushes Solid updates and either awaits explicit overlay readiness or settles one animation frame for layout. */
async function settleAction(
  host: LegoDebugHost,
  waitForReady: ReadinessPredicate | undefined,
  signal: AbortSignal
): Promise<LegoUiSettledMode> {
  if (!waitForReady) {
    await settleUi(signal);
    return 'layout';
  }

  const ready = await waitForCondition(host, waitForReady, signal, overlayReadyTimeoutMs);
  await settleUi(signal);
  return ready ? 'ready' : 'layout';
}

/** Builds a DOM readiness predicate for opening or closing `overlay`. */
function overlayReadyPredicate(
  host: LegoDebugHost,
  overlay: LegoUiOverlayName,
  expectOpen: boolean,
  ownerId?: string
): ReadinessPredicate {
  return () => {
    const boardLayer = host.boardControls()?.debug?.layer();
    const uiContainer = boardLayer?.parentElement ?? document;

    switch (overlay) {
      case 'catalog': {
        const dialog = queryDialog(uiContainer, 'Parts and Options');
        return expectOpen ? Boolean(dialog && dialog.open) : !dialog || !dialog.open;
      }

      case 'brushStudio': {
        const dialog = queryDialog(uiContainer, 'Brush studio');
        return expectOpen ? Boolean(dialog && dialog.open) : !dialog || !dialog.open;
      }

      case 'abrViewer': {
        const dialog = queryDialog(uiContainer, 'ABR brush editor');
        if (!expectOpen) {
          return !dialog || !dialog.open;
        }

        // Stop waiting if the region boundary caught an error or the viewer closed while loading.
        if (host.abrViewer() !== 'open' || uiContainer.querySelector('[aria-label="The brush file viewer failed"]')) {
          return true;
        }

        // Wait until the lazy `<Viewer>` subtree mounts beside `<header>` inside `<dialog>`.
        return Boolean(dialog && dialog.open && dialog.children.length > 1);
      }

      case 'fileMenu': {
        const element = uiContainer.querySelector('[data-lego-overlay="fileMenu"]');
        return expectOpen ? element !== null : element === null;
      }

      case 'popup': {
        const element = uiContainer.querySelector('[data-lego-overlay="popup"], [data-lego-overlay="fileMenu"]');
        return expectOpen ? element !== null : element === null;
      }

      case 'spawnMenu': {
        const element = uiContainer.querySelector('[data-lego-overlay="spawnMenu"]');
        return expectOpen ? element !== null : element === null;
      }

      case 'editLayout': {
        const element = uiContainer.querySelector('[data-lego-overlay="editBar"]');
        return expectOpen ? element !== null : element === null;
      }

      case 'swatchPanel': {
        if (!expectOpen) {
          return host.openPanel() === undefined && (boardLayer?.querySelector('[data-panel][data-owned]') ?? null) === null;
        }

        const expectedOwner = ownerId ?? host.openPanel();
        const visible = host.boardControls()?.debug?.visible() ?? [];
        const hasVisibleOwned = visible.some((entry) => entry.panel.owner === expectedOwner);
        return hasVisibleOwned && (boardLayer?.querySelector('[data-panel][data-owned]') ?? null) !== null;
      }
    }
  };
}

async function waitForCondition(
  _host: LegoDebugHost,
  predicate: ReadinessPredicate,
  signal: AbortSignal,
  timeoutMs: number
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  flush();
  await Promise.resolve();

  while (!signal.aborted) {
    if (untrack(predicate, false)) {
      return true;
    }

    if (Date.now() >= deadline) {
      return false;
    }

    await settleUi(signal);
  }

  return false;
}

/** Flushes Solid updates synchronously and waits one animation frame (or microtask when RAF is unavailable). */
async function settleUi(signal: AbortSignal): Promise<void> {
  flush();
  await Promise.resolve();
  if (signal.aborted) {
    return;
  }

  if (typeof requestAnimationFrame === 'function') {
    await new Promise<void>((resolve) => {
      const frame = requestAnimationFrame(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      });
      const onAbort = () => {
        cancelAnimationFrame(frame);
        resolve();
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  flush();
}

function describeActiveElement(): LegoUiState['focus']['activeElement'] {
  if (typeof document === 'undefined') {
    return null;
  }

  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body || active === document.documentElement) {
    return null;
  }

  const partId = active.closest<HTMLElement>('[data-part]')?.dataset.part ?? null;
  return {
    tag: active.tagName.toLowerCase(),
    role: active.getAttribute('role'),
    ariaLabel: active.getAttribute('aria-label'),
    partId
  };
}

function readTheme(
  boardLayer: HTMLElement | undefined,
  cellSize: number,
  faceMode: FaceMode
): LegoUiState['theme'] {
  const editor = boardLayer?.closest<HTMLElement>('[style*="--lego-cell"]') ?? boardLayer?.parentElement;
  const declared = editor?.dataset.theme;
  const computedScheme =
    editor && typeof getComputedStyle === 'function' ? getComputedStyle(editor).colorScheme : '';
  const colorScheme: 'light' | 'dark' =
    declared === 'dark' || computedScheme.trim() === 'dark' ? 'dark' : 'light';

  return {
    name: declared ?? colorScheme,
    colorScheme,
    faceMode,
    plateRadius: plateRadius(cellSize)
  };
}

function readExecutionMode(engine: PaintSession['engine']): ExecutionMode | null {
  try {
    return engine.mode();
  } catch {
    return null;
  }
}

function readElementRect(element: Element | null | undefined): LegoUiRect | null {
  if (!element) {
    return null;
  }

  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }

  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function queryDialog(container: ParentNode, ariaLabel: string): HTMLDialogElement | null {
  const selector = `dialog[aria-label="${ariaLabel}"]`;
  return container.querySelector<HTMLDialogElement>(selector) ?? document.querySelector<HTMLDialogElement>(selector);
}

/** Computes the union rect of visible spawn menu buttons/cards, falling back to the pie ring box in jsdom. */
function readSpawnMenuRect(uiContainer: ParentNode, at: Point): LegoUiRect {
  const spawnRoot = uiContainer.querySelector<HTMLElement>('[data-lego-overlay="spawnMenu"]');
  const boxes: LegoUiRect[] = [];

  if (spawnRoot) {
    for (const child of spawnRoot.children) {
      const childRect = readElementRect(child);
      if (childRect) {
        boxes.push(childRect);
      }
    }

    for (const button of spawnRoot.querySelectorAll<HTMLElement>('button[aria-pressed]')) {
      const buttonRect = readElementRect(button);
      if (buttonRect) {
        boxes.push(buttonRect);
      }
    }
  }

  if (boxes.length > 0) {
    const left = Math.min(...boxes.map((box) => box.left));
    const top = Math.min(...boxes.map((box) => box.top));
    const right = Math.max(...boxes.map((box) => box.left + box.width));
    const bottom = Math.max(...boxes.map((box) => box.top + box.height));
    return { left, top, width: right - left, height: bottom - top };
  }

  return {
    left: at.x - spawnRingFallbackRadius,
    top: at.y - spawnRingFallbackRadius,
    width: spawnRingFallbackRadius * 2,
    height: spawnRingFallbackRadius * 2
  };
}

function centeredModalFallback(viewport: LegoUiRect): LegoUiRect | null {
  if (viewport.width <= 0 || viewport.height <= 0) {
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

function toDomRect(rect: LegoUiRect): DOMRect {
  if (typeof DOMRect === 'function') {
    return new DOMRect(rect.left, rect.top, rect.width, rect.height);
  }

  return {
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    toJSON: () => rect
  } as DOMRect;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isValidPoint(value: unknown): value is Point {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as Point).x === 'number' &&
    typeof (value as Point).y === 'number' &&
    Number.isFinite((value as Point).x) &&
    Number.isFinite((value as Point).y)
  );
}

function isValidCell(value: unknown): value is Cell {
  return (
    value !== null &&
    typeof value === 'object' &&
    Number.isInteger((value as Cell).column) &&
    Number.isInteger((value as Cell).row)
  );
}

function isValidSpan(value: unknown): value is Span {
  return (
    value !== null &&
    typeof value === 'object' &&
    Number.isInteger((value as Span).columns) &&
    Number.isInteger((value as Span).rows) &&
    (value as Span).columns >= 1 &&
    (value as Span).columns <= maxSpan &&
    (value as Span).rows >= 1 &&
    (value as Span).rows <= maxSpan
  );
}

function isOverlayType(value: string): value is LegoUiOverlayType {
  return overlayTypes.has(value as LegoUiOverlayType);
}

function fail(code: LegoUiErrorCode, message: string): { ok: false; error: LegoUiActionError } {
  return { ok: false, error: { code, message } };
}

/** Stack of mounted debug surfaces so disposing a newer mount restores the previous live studio. */
const installedSurfaces: LegoDebugApi[] = [];

const emptyIdSet: ReadonlySet<string> = new Set();

const modalNames: readonly LegoModalName[] = ['catalog', 'abrViewer', 'brushStudio'];

const overlayTypes: ReadonlySet<LegoUiOverlayType> = new Set<LegoUiOverlayType>([
  'selectionBar',
  'editBar',
  'discardCapsule',
  'spawnMenu',
  'fileMenu',
  'popup',
  'catalog',
  'abrViewer',
  'brushStudio'
]);

const overlaySelector =
  '[data-lego-overlay], dialog[aria-label="Brush studio"], dialog[aria-label="ABR brush editor"], dialog[aria-label="Parts and Options"]';

/** Synthetic pointer id reserved for programmatic reducer dispatches so it never collides with real pointers. */
const debugPointerId = 2_147_483_646;

/** Fallback hit-box radius around `SpawnMenu`'s anchor when unlaid-out in jsdom. */
const spawnRingFallbackRadius = 84;

/** Maximum milliseconds `act()` waits for an overlay (including lazy dialogs) to reach DOM readiness. */
const overlayReadyTimeoutMs = 5000;

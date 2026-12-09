import { flush, onCleanup, untrack } from 'solid-js';
import type { FaceMode } from '../../../features/developer/createDeveloperSettings';
import type { ExecutionMode } from '../../../features/engine/openPaintTransport';
import type { PaintSession } from '../../../features/session';
import {
  cellGap,
  dockedRoom,
  findPart,
  freeSpot,
  maxSpan,
  newId,
  panelFrame,
  panelPadding,
  partData,
  partsBounds,
  pinPanels,
  placePart,
  pruneOwned,
  putPanel,
  replacePanel,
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
import { pinnedOrigins, type Drag } from '../boardView/boardInteraction';
import type { BoardControls, BoardDebugBridge } from '../BoardView';
import { partJoins, type Joins } from '../fusion';
import { plateRadius, type createGrid } from '../grid';
import { unpackKit, type createKits } from '../kits';
import { kindLabel, lookOf, partDefaultSpan, partDefinition, partGroup, partLooks, partStretch } from '../parts';
import type { Popup } from '../parts/definition';
import type { CatalogTarget } from '../PartsTray';
import { canDropParts, openChain, visiblePanels } from '../windows';
import type { WorkspaceId, Workspaces } from '../workspaces';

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

/** Open overlay descriptor in bottom-to-top paint order. */
export type LegoUiOverlay = {
  name: LegoUiOverlayType;
  kind: 'bar' | 'menu' | 'popup' | 'modal';
  rect: LegoUiRect | null;
  props: Record<string, unknown>;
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
      /** Target part id when opening a look chooser (`popup`) or swatch folder (`swatchPanel`). */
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
      /** Overlay to close; omit to close the topmost open overlay (same as Escape / Back). */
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
      /** Optional multiple part ids to select together (overrides `partId` when supplied). */
      partIds?: readonly string[];
    }
  | {
      type: 'movePart';
      partId: string;
      /** Target cell on `panelId` (or the part's current panel when omitted). */
      cell: Cell;
      /** Optional destination panel id; defaults to the part's current panel. */
      panelId?: string;
      /** Optional new span applied along with the move. */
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
      /** Optional destination panel id; omit to place on a new panel at `freeSpot`. */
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

/** Typed error codes returned by `act()` for invalid, unknown, or disallowed actions. */
export type LegoUiErrorCode =
  | 'unknown_action'
  | 'invalid_action'
  | 'unknown_overlay'
  | 'unknown_part'
  | 'unknown_panel'
  | 'unknown_kind'
  | 'unknown_workspace'
  | 'precondition_failed'
  | 'disposed';

/** Structured failure detail returned by `act()` instead of throwing on bad input. */
export type LegoUiActionError = {
  code: LegoUiErrorCode;
  message: string;
};

/** Result returned by `act()` after flushing Solid updates and waiting one frame to settle. */
export type LegoUiActionResult =
  | {
      ok: true;
      state: LegoUiState;
      createdPartId?: string;
      createdPanelId?: string;
    }
  | {
      ok: false;
      error: LegoUiActionError;
      state?: LegoUiState;
    };

/** Dev-only LEGO UI introspection and action surface registered on `globalThis.__paintLegoDebug`. */
export type LegoDebugApi = {
  /** Returns an untracked, JSON-serializable snapshot of the live LEGO board, parts, workspace, and overlays. */
  getUiState(): LegoUiState;
  /** Returns the topmost overlay, part, panel, or board area at client coordinate `{ x, y }` with local coordinates. */
  hitTest(point: Point): LegoUiHitTestResult;
  /**
   * Runs one UI action through the same operator, reducer, or host path a user uses.
   * Flushes Solid's reactive queue and awaits one animation frame (or a microtask when `requestAnimationFrame` is
   * absent) before reading and returning the settled `getUiState()`. CSS transitions (such as `.part`'s 120 ms slide)
   * may still be animating while `getUiState()` reports the committed target layout.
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
  /** Runs the studio's Escape / Back close chain, returning whether an overlay or mode was closed. */
  closeTopmostOverlay: () => boolean;
};

declare global {
  var __paintLegoDebug: LegoDebugApi | undefined;
}

/**
 * Installs the dev-only LEGO UI introspection surface on `globalThis.__paintLegoDebug` under the current Solid
 * owner, and removes it on disposal. Creates no signals or effects; all reads execute inside `untrack(..., false)`.
 */
export function installLegoDebugSurface(host: LegoDebugHost): LegoDebugApi {
  let disposed = false;
  const lifetime = new AbortController();

  const api: LegoDebugApi = {
    getUiState,
    hitTest,
    act
  };

  globalThis.__paintLegoDebug = api;
  onCleanup(() => {
    disposed = true;
    lifetime.abort(new Error('The LEGO debug surface was disposed.'));
    if (globalThis.__paintLegoDebug === api) {
      delete globalThis.__paintLegoDebug;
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

    await settleUi(lifetime.signal);
    if (disposed) {
      return { ok: false, error: { code: 'disposed', message: 'The LEGO debug surface was disposed during action.' } };
    }

    return {
      ok: true,
      state: getUiState(),
      ...(outcome.createdPartId !== undefined ? { createdPartId: outcome.createdPartId } : {}),
      ...(outcome.createdPanelId !== undefined ? { createdPanelId: outcome.createdPanelId } : {})
    };
  }
}

type ActionExecutionOutcome =
  | { ok: true; createdPartId?: string; createdPanelId?: string }
  | { ok: false; error: LegoUiActionError };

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

/** Hit-tests client coordinate `point` against overlays, visible parts, visible panels, and the board viewport. */
function performHitTest(host: LegoDebugHost, point: Point): LegoUiHitTestResult {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return { hit: false, target: 'none', point: { x: point?.x ?? NaN, y: point?.y ?? NaN }, local: null };
  }

  const layout = readBoardLayout(host);
  const { view, visible, pitch, drag } = layout;
  const viewport: LegoUiRect = { left: view.left, top: view.top, width: view.width, height: view.height };
  const overlays = collectOverlays(host, layout, viewport);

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

  // A panel being moved sits at z-index 3 above every other panel; remaining panels hit-test in reverse paint order.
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

/** Dispatches one `LegoUiAction` through the studio's existing operators, reducer, and board commit paths. */
async function executeAction(host: LegoDebugHost, action: LegoUiAction): Promise<ActionExecutionOutcome> {
  switch (action.type) {
    case 'openOverlay':
      return openOverlayAction(host, action);

    case 'closeOverlay':
      return closeOverlayAction(host, action.overlay);

    case 'setEditing':
      if (typeof action.editing !== 'boolean') {
        return fail('invalid_action', '`setEditing` requires a boolean `editing` field.');
      }

      if (action.editing) {
        await host.session.operators.dispatch('studio.editLayout', undefined, { source: 'debug' });
      } else {
        host.exitEdit();
      }

      return { ok: true };

    case 'selectPart':
      return selectPartAction(host, action);

    case 'movePart':
      return movePartAction(host, action);

    case 'resizePart':
      return resizePartAction(host, action);

    case 'spawnPart':
      return spawnPartAction(host, action);

    case 'removePart':
      return removePartAction(host, action.partId);

    case 'switchWorkspace':
      return switchWorkspaceAction(host, action.workspaceId);

    default:
      return fail('unknown_action', `Unknown UI action "${String((action as { type?: unknown }).type)}".`);
  }
}

async function openOverlayAction(
  host: LegoDebugHost,
  action: Extract<LegoUiAction, { type: 'openOverlay' }>
): Promise<ActionExecutionOutcome> {
  switch (action.overlay) {
    case 'catalog': {
      const target = action.target ?? 'parts';
      if (target !== 'parts' && target !== 'interface') {
        return fail('invalid_action', `Invalid catalog target "${String(target)}". Expected "parts" or "interface".`);
      }

      if (target === 'interface') {
        await host.session.operators.dispatch('studio.openOptions', undefined, { source: 'debug' });
      } else {
        host.openCatalog('parts');
      }

      return { ok: true };
    }

    case 'brushStudio': {
      if (action.startOnPen || action.measure) {
        await host.session.operators.dispatch(
          'studio.openPen',
          { measure: Boolean(action.measure) },
          { source: 'debug' }
        );
      } else {
        await host.session.operators.dispatch('studio.openBrushEditor', undefined, { source: 'debug' });
      }

      return { ok: true };
    }

    case 'abrViewer': {
      const outcome = await host.session.operators.dispatch('studio.openAbrViewer', undefined, { source: 'debug' });
      if (outcome.status !== 'ok') {
        return fail('precondition_failed', `Could not open ABR viewer (${outcome.status}).`);
      }

      return { ok: true };
    }

    case 'editLayout': {
      await host.session.operators.dispatch('studio.editLayout', undefined, { source: 'debug' });
      return { ok: true };
    }

    case 'fileMenu': {
      const anchor = findPartAnchorRect(host, undefined, 'action:file');
      host.setPopup({ popup: { kind: 'part', partKind: 'action:file' }, rect: anchor });
      return { ok: true };
    }

    case 'popup': {
      if (action.partKind !== undefined) {
        if (!partDefinition(action.partKind)) {
          return fail('unknown_kind', `Unknown part kind "${action.partKind}".`);
        }

        const anchor = findPartAnchorRect(host, action.partId, action.partKind);
        host.setPopup({ popup: { kind: 'part', partKind: action.partKind }, rect: anchor });
        return { ok: true };
      }

      if (action.partId !== undefined) {
        const found = findPart(host.workspaces.board.latest(), action.partId);
        if (!found) {
          return fail('unknown_part', `Unknown part "${action.partId}".`);
        }

        if (!partLooks(found.part.kind)) {
          return fail('precondition_failed', `Part "${action.partId}" (${found.part.kind}) has no look chooser.`);
        }

        const anchor = findPartAnchorRect(host, action.partId, found.part.kind);
        host.setPopup({ popup: { kind: 'looks', id: action.partId }, rect: anchor });
        return { ok: true };
      }

      return fail('invalid_action', 'Opening `popup` requires `partKind` or a look-capable `partId`.');
    }

    case 'spawnMenu': {
      if (!host.editing()) {
        return fail('precondition_failed', 'Spawn menu requires edit mode. Enter edit mode first.');
      }

      const debug = host.boardControls()?.debug;
      if (!debug) {
        return fail('precondition_failed', 'Board controls are not mounted.');
      }

      const area = debug.boardSafeArea();
      const view = debug.view();
      const point = action.at ?? { x: view.left + area.left + area.width / 2, y: view.top + area.top + area.height / 2 };
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
        return fail('invalid_action', 'Spawn menu `at` coordinates must be finite numbers.');
      }

      debug.dispatch({ type: 'open-spawn-menu', point });
      return { ok: true };
    }

    case 'swatchPanel': {
      if (!action.partId) {
        return fail('invalid_action', 'Opening `swatchPanel` requires `partId`.');
      }

      const found = findPart(host.workspaces.board.latest(), action.partId);
      if (!found) {
        return fail('unknown_part', `Unknown part "${action.partId}".`);
      }

      host.setOpenPanel(action.partId);
      return { ok: true };
    }

    default:
      return fail('unknown_overlay', `Unknown overlay "${String(action.overlay)}".`);
  }
}

function closeOverlayAction(
  host: LegoDebugHost,
  overlay: LegoUiOverlayName | undefined
): ActionExecutionOutcome {
  if (overlay === undefined) {
    const debug = host.boardControls()?.debug;
    if (host.abrViewer() === 'open') {
      host.closeAbrViewer();
      return { ok: true };
    }

    if (host.editing() && debug?.spawn()) {
      debug.dispatch({ type: 'close-spawn-menu' });
      return { ok: true };
    }

    host.closeTopmostOverlay();
    return { ok: true };
  }

  switch (overlay) {
    case 'catalog':
      host.closeCatalog();
      return { ok: true };

    case 'brushStudio':
      host.closeStudio();
      return { ok: true };

    case 'abrViewer':
      if (host.abrViewer() === 'open') {
        host.closeAbrViewer();
      }

      return { ok: true };

    case 'fileMenu': {
      const current = host.popup()?.popup;
      if (current?.kind === 'part' && current.partKind === 'action:file') {
        host.setPopup(undefined);
      }

      return { ok: true };
    }

    case 'popup':
      host.setPopup(undefined);
      return { ok: true };

    case 'spawnMenu':
      host.boardControls()?.debug?.dispatch({ type: 'close-spawn-menu' });
      return { ok: true };

    case 'swatchPanel':
      host.setOpenPanel(undefined);
      return { ok: true };

    case 'editLayout':
      host.exitEdit();
      return { ok: true };

    default:
      return fail('unknown_overlay', `Unknown overlay "${String(overlay)}".`);
  }
}

function selectPartAction(
  host: LegoDebugHost,
  action: Extract<LegoUiAction, { type: 'selectPart' }>
): ActionExecutionOutcome {
  if (!host.editing()) {
    return fail('precondition_failed', 'Cannot select parts outside edit mode. Enter edit mode first.');
  }

  const debug = host.boardControls()?.debug;
  if (!debug) {
    return fail('precondition_failed', 'Board controls are not mounted.');
  }

  const ids = action.partIds !== undefined ? [...action.partIds] : action.partId === null ? [] : [action.partId];
  if (ids.length === 0) {
    debug.setSelected(new Set<string>());
    return { ok: true };
  }

  const board = host.workspaces.board.latest();
  for (const id of ids) {
    if (typeof id !== 'string' || !findPart(board, id)) {
      return fail('unknown_part', `Unknown part "${String(id)}".`);
    }
  }

  // Single-part selection routes through the board reducer's exact press-part + pointer-up tap sequence.
  if (ids.length === 1) {
    const id = ids[0]!;
    const visible = debug.visible();
    const entry = visible.find((candidate) => candidate.panel.parts.some((part) => part.id === id));
    const part = entry?.panel.parts.find((candidate) => candidate.id === id);
    if (!entry || !part) {
      return fail('precondition_failed', `Part "${id}" is not currently visible.`);
    }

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

    flush(() =>
      debug.dispatch({
        type: 'press-part',
        pointer: debugPointerId,
        point: center,
        panel: entry.panel,
        part,
        origin: entry.frame.origin,
        elementRect: rect
      })
    );
    flush(() =>
      debug.dispatch({
        type: 'pointer-up',
        pointer: debugPointerId,
        point: center
      })
    );
    return { ok: true };
  }

  debug.setSelected(new Set(ids));
  return { ok: true };
}

function movePartAction(
  host: LegoDebugHost,
  action: Extract<LegoUiAction, { type: 'movePart' }>
): ActionExecutionOutcome {
  if (!isValidCell(action.cell)) {
    return fail('invalid_action', '`movePart` requires integer `cell.column` and `cell.row`.');
  }

  if (action.span !== undefined && !isValidSpan(action.span)) {
    return fail('invalid_action', `\`span\` must have integer \`columns\` and \`rows\` between 1 and ${maxSpan}.`);
  }

  const board = host.workspaces.board.latest();
  const found = findPart(board, action.partId);
  if (!found) {
    return fail('unknown_part', `Unknown part "${action.partId}".`);
  }

  const targetPanelId = action.panelId ?? found.panel.id;
  const targetPanel = board.panels.find((panel) => panel.id === targetPanelId);
  if (!targetPanel) {
    return fail('unknown_panel', `Unknown panel "${targetPanelId}".`);
  }

  if (!canDropParts(board, targetPanel, new Set([action.partId]))) {
    return fail('precondition_failed', `Cannot drop part "${action.partId}" into its own owned panel "${targetPanelId}".`);
  }

  const layout = readBoardLayout(host);
  const origins = collectPanelOrigins(board, layout);
  const movedPart: Part = {
    ...found.part,
    cell: { column: action.cell.column, row: action.cell.row },
    ...(action.span ? { span: { columns: action.span.columns, rows: action.span.rows } } : {})
  };

  let nextBoard: Board;
  if (targetPanel.id === found.panel.id) {
    const remaining = targetPanel.parts.filter((part) => part.id !== action.partId);
    const room = targetPanel.dock
      ? dockedRoom(remaining, movedPart.cell, movedPart.span, partStretch)
      : { parts: remaining, cell: movedPart.cell };
    const placed = placePart(room.parts, { ...movedPart, cell: room.cell });
    nextBoard = replacePanel(board, targetPanel.id, { ...targetPanel, parts: placed });
  } else {
    const withoutSource = {
      ...board,
      panels: board.panels.flatMap((panel) => {
        if (panel.id !== found.panel.id) {
          return [panel];
        }

        const parts = panel.parts.filter((part) => part.id !== action.partId);
        return parts.length === 0 && (!panel.floating || panel.removeWhenEmpty) ? [] : [{ ...panel, parts }];
      })
    };
    const dest = withoutSource.panels.find((panel) => panel.id === targetPanel.id);
    if (!dest) {
      return fail('unknown_panel', `Destination panel "${targetPanel.id}" is no longer present.`);
    }

    const room = dest.dock
      ? dockedRoom(dest.parts, movedPart.cell, movedPart.span, partStretch)
      : { parts: dest.parts, cell: movedPart.cell };
    const placed = placePart(room.parts, { ...movedPart, cell: room.cell });
    nextBoard = putPanel(withoutSource, { ...dest, parts: placed });
  }

  const committed = pruneOwned(pinPanels(layout.pitch, nextBoard, origins, layout.view));
  host.workspaces.board.set(committed);
  return { ok: true };
}

function resizePartAction(
  host: LegoDebugHost,
  action: Extract<LegoUiAction, { type: 'resizePart' }>
): ActionExecutionOutcome {
  if (!isValidSpan(action.span)) {
    return fail('invalid_action', `\`resizePart\` requires integer \`columns\` and \`rows\` between 1 and ${maxSpan}.`);
  }

  const board = host.workspaces.board.latest();
  const found = findPart(board, action.partId);
  if (!found) {
    return fail('unknown_part', `Unknown part "${action.partId}".`);
  }

  const debug = host.boardControls()?.debug;
  if (!debug) {
    return fail('precondition_failed', 'Board controls are not mounted.');
  }

  const pitch = host.grid.pitch();
  const rendered = debug
    .visible()
    .find((entry) => entry.panel.id === found.panel.id)
    ?.panel.parts.find((part) => part.id === action.partId);
  const startSpan = rendered?.span ?? found.part.span;

  // Routes through the reducer's exact start-resize + pointer-up transition (preserving dock/pin rules).
  flush(() =>
    debug.dispatch({
      type: 'start-resize',
      pointer: debugPointerId,
      point: { x: 0, y: 0 },
      panel: found.panel.id,
      id: action.partId,
      span: startSpan
    })
  );
  flush(() =>
    debug.dispatch({
      type: 'pointer-up',
      pointer: debugPointerId,
      point: {
        x: (action.span.columns - startSpan.columns) * pitch,
        y: (action.span.rows - startSpan.rows) * pitch
      }
    })
  );
  return { ok: true };
}

function spawnPartAction(
  host: LegoDebugHost,
  action: Extract<LegoUiAction, { type: 'spawnPart' }>
): ActionExecutionOutcome {
  if (typeof action.kind !== 'string' || action.kind.length === 0) {
    return fail('invalid_action', '`spawnPart` requires a non-empty `kind`.');
  }

  if (action.kind !== 'floating' && !partDefinition(action.kind)) {
    return fail('unknown_kind', `Unknown part kind "${action.kind}".`);
  }

  const span = action.span ?? partDefaultSpan(action.kind);
  if (!isValidSpan(span)) {
    return fail('invalid_action', `\`span\` must have integer \`columns\` and \`rows\` between 1 and ${maxSpan}.`);
  }

  if (action.cell !== undefined && !isValidCell(action.cell)) {
    return fail('invalid_action', '`cell` must have integer `column` and `row`.');
  }

  const layout = readBoardLayout(host);
  const board = host.workspaces.board.latest();

  if (action.kind === 'floating') {
    const panelId = newId('panel');
    const at = freeSpot(layout.pitch, board, layout.view, span, 16, partStretch);
    const next = putPanel(board, { id: panelId, at, floating: true, parts: [] });
    host.workspaces.board.set(next);
    if (host.catalog() !== undefined) {
      host.closeCatalog();
    }

    return { ok: true, createdPanelId: panelId };
  }

  const partId = newId('part');
  let panelId: string;
  let nextBoard: Board;

  if (action.panelId !== undefined) {
    const dest = board.panels.find((panel) => panel.id === action.panelId);
    if (!dest) {
      return fail('unknown_panel', `Unknown panel "${action.panelId}".`);
    }

    panelId = dest.id;
    const origins = collectPanelOrigins(board, layout);
    const wanted = action.cell ?? { column: 0, row: 0 };
    const room = dest.dock
      ? dockedRoom(dest.parts, wanted, span, partStretch)
      : { parts: dest.parts, cell: wanted };
    const placed = placePart(room.parts, { id: partId, kind: action.kind, cell: room.cell, span });
    nextBoard = pinPanels(layout.pitch, putPanel(board, { ...dest, parts: placed }), origins, layout.view);
  } else {
    panelId = newId('panel');
    const at = freeSpot(layout.pitch, board, layout.view, span, 16, partStretch);
    nextBoard = putPanel(board, {
      id: panelId,
      at,
      parts: [{ id: partId, kind: action.kind, cell: { column: 0, row: 0 }, span }]
    });
  }

  // Attach the default owned panel for swatches/openers, matching `endPartDrag` in `boardInteraction.ts`.
  const ownedDefaults = partDefinition(action.kind)?.owned;
  if (ownedDefaults) {
    nextBoard = putPanel(nextBoard, {
      id: newId('panel'),
      at: { x: 0, y: 0 },
      owner: partId,
      parts: unpackKit({ parts: ownedDefaults.parts, owned: [] }).parts
    });
  }

  host.workspaces.board.set(nextBoard);
  if (host.catalog() !== undefined) {
    host.closeCatalog();
  }

  return { ok: true, createdPartId: partId, createdPanelId: panelId };
}

function removePartAction(host: LegoDebugHost, partId: string): ActionExecutionOutcome {
  const board = host.workspaces.board.latest();
  if (typeof partId !== 'string' || !findPart(board, partId)) {
    return fail('unknown_part', `Unknown part "${String(partId)}".`);
  }

  const next = putAwaySelectedBoard(board, new Set([partId]));
  host.workspaces.board.set(next);

  const debug = host.boardControls()?.debug;
  if (debug) {
    const selected = debug.selection();
    if (selected.has(partId)) {
      const remaining = new Set(selected);
      remaining.delete(partId);
      debug.setSelected(remaining);
    }
  }

  const openOwner = host.openPanel();
  if (openOwner !== undefined && !openChain(next, openOwner).has(openOwner)) {
    host.setOpenPanel(undefined);
  }

  return { ok: true };
}

async function switchWorkspaceAction(
  host: LegoDebugHost,
  workspaceId: WorkspaceId
): Promise<ActionExecutionOutcome> {
  if (!host.workspaces.list.some((entry) => entry.id === workspaceId)) {
    return fail('unknown_workspace', `Unknown workspace "${String(workspaceId)}".`);
  }

  await host.session.operators.dispatch('workspace.switch', { id: workspaceId }, { source: 'debug' });
  return { ok: true };
}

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
      column: panelBounds.column,
      row: panelBounds.row,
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
        column: part.cell.column,
        row: part.cell.row,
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

/** Collects every open overlay in bottom-to-top paint order with client rects and key properties. */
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
    const barElement = boardLayer?.querySelector<HTMLElement>('[role="toolbar"][aria-label="Selected parts"]');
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

  // 3. DiscardCapsule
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

  // 4. SpawnMenu (z-index 940)
  const spawn = debug?.spawn();
  if (editing && spawn) {
    overlays.push({
      name: 'spawnMenu',
      kind: 'menu',
      rect: readSpawnMenuRect(uiContainer, boardLayer, spawn.at),
      props: {
        at: { x: spawn.at.x, y: spawn.at.y },
        hidden: carrying,
        held: spawn.held !== undefined
      }
    });
  }

  // 5. Popup / FileMenu (z-index 950)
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

  // 6. Parts & Options catalog modal
  if (catalogTarget !== undefined) {
    const dialog = queryDialog(uiContainer, 'Parts and Options');
    const fallbackRect = viewport.width > 0 && viewport.height > 0 ? viewport : null;
    overlays.push({
      name: 'catalog',
      kind: 'modal',
      rect: readElementRect(dialog) ?? fallbackRect,
      props: { target: catalogTarget, away: carrying }
    });
  }

  // 7. ABR viewer modal
  if (host.abrViewer() === 'open') {
    const dialog = queryDialog(uiContainer, 'ABR brush editor');
    overlays.push({
      name: 'abrViewer',
      kind: 'modal',
      rect: readElementRect(dialog) ?? centeredModalFallback(viewport),
      props: {}
    });
  }

  // 8. Brush studio modal
  if (host.studioOpen()) {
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

  return overlays;
}

/** Returns panels ordered topmost-first for hit-testing, lifting an actively dragged panel to the top. */
function orderPanelsTopFirst(
  visible: readonly VisiblePanelEntry[],
  movingPanelId: string | undefined
): VisiblePanelEntry[] {
  const reversed = [...visible].reverse();
  if (!movingPanelId) {
    return reversed;
  }

  const index = reversed.findIndex((entry) => entry.panel.id === movingPanelId);
  if (index <= 0) {
    return reversed;
  }

  const [moving] = reversed.splice(index, 1);
  reversed.unshift(moving!);
  return reversed;
}

/** Collects current view-local cell (0, 0) origins for every panel so moves preserve panel placement. */
function collectPanelOrigins(board: Board, layout: BoardLayoutSnapshot): Map<string, Point> {
  const origins = new Map<string, Point>();
  for (const entry of layout.visible) {
    origins.set(entry.panel.id, entry.frame.origin);
  }

  for (const panel of board.panels) {
    if (!origins.has(panel.id) && panel.owner === undefined) {
      origins.set(
        panel.id,
        panelFrame(layout.pitch, panel, layout.view, layout.editing, layout.area, partStretch).origin
      );
    }
  }

  return origins;
}

/** Resolves a popup anchor `DOMRect` from a matching part element, its computed geometry, or the center of `safeArea`. */
function findPartAnchorRect(host: LegoDebugHost, partId?: string, partKind?: string): DOMRect {
  const layout = readBoardLayout(host);
  const boardLayer = layout.debug?.layer();

  if (partId) {
    const element = boardLayer?.querySelector<HTMLElement>(`[data-part="${CSS.escape(partId)}"]`);
    const domRect = readElementRect(element);
    if (domRect) {
      return toDomRect(domRect);
    }

    const entry = layout.visible.find((candidate) => candidate.panel.parts.some((part) => part.id === partId));
    const part = entry?.panel.parts.find((candidate) => candidate.id === partId);
    if (entry && part) {
      const joins = computePanelJoins(entry.panel.parts, layout.debug);
      return toDomRect(
        computePartClientRect(
          layout.view,
          entry,
          partsBounds(entry.panel.parts),
          part,
          layout.pitch,
          host.grid.length,
          joins.get(part.id)
        )
      );
    }
  }

  if (partKind) {
    const entry = layout.visible.find((candidate) => candidate.panel.parts.some((part) => part.kind === partKind));
    const part = entry?.panel.parts.find((candidate) => candidate.kind === partKind);
    if (entry && part) {
      const joins = computePanelJoins(entry.panel.parts, layout.debug);
      return toDomRect(
        computePartClientRect(
          layout.view,
          entry,
          partsBounds(entry.panel.parts),
          part,
          layout.pitch,
          host.grid.length,
          joins.get(part.id)
        )
      );
    }
  }

  const centerX = layout.view.left + layout.area.left + layout.area.width / 2;
  const centerY = layout.view.top + layout.area.top + layout.area.height / 2;
  return toDomRect({ left: centerX, top: centerY, width: layout.cellSize, height: layout.cellSize });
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
function readSpawnMenuRect(
  uiContainer: ParentNode,
  boardLayer: HTMLElement | undefined,
  at: Point
): LegoUiRect {
  const buttons = [...uiContainer.querySelectorAll<HTMLElement>('button[aria-pressed]')].filter(
    (element) => !boardLayer?.contains(element)
  );
  const spawnRoot = buttons[0]?.closest<HTMLElement>('[data-keeps-panel]');
  const boxes: LegoUiRect[] = [];

  if (spawnRoot) {
    for (const child of spawnRoot.children) {
      const childRect = readElementRect(child);
      if (childRect) {
        boxes.push(childRect);
      }
    }

    for (const button of buttons) {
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

function isValidCell(cell: Cell | undefined): cell is Cell {
  return (
    cell !== undefined &&
    typeof cell === 'object' &&
    Number.isInteger(cell.column) &&
    Number.isInteger(cell.row)
  );
}

function isValidSpan(span: Span | undefined): span is Span {
  return (
    span !== undefined &&
    typeof span === 'object' &&
    Number.isInteger(span.columns) &&
    Number.isInteger(span.rows) &&
    span.columns >= 1 &&
    span.columns <= maxSpan &&
    span.rows >= 1 &&
    span.rows <= maxSpan
  );
}

function fail(code: LegoUiErrorCode, message: string): ActionExecutionOutcome {
  return { ok: false, error: { code, message } };
}

const emptyIdSet: ReadonlySet<string> = new Set();

/** Synthetic pointer id reserved for programmatic reducer dispatches so it never collides with real pointers. */
const debugPointerId = 2_147_483_646;

/** Fallback hit-box radius around `SpawnMenu`'s anchor (`ringRadius = 64` plus button half-width) when unlaid-out. */
const spawnRingFallbackRadius = 84;

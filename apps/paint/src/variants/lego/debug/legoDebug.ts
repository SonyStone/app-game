import { flush, onCleanup, untrack } from 'solid-js';
import type { FaceMode } from '../../../features/developer';
import type { ExecutionMode } from '../../../features/engine';
import type { PaintSession } from '../../../features/session';
import {
  cellGap,
  findPart,
  panelPadding,
  partsBounds,
  type Cell,
  type Point,
  type Rect,
  type Span
} from '../board';
import type { BoardControls } from '../BoardView';
import { createBoardDebugGestures, type BoardGestureResult } from '../boardView/boardDebugGestures';
import { insideRect } from '../boardView/boardGeometry';
import { plateRadius, type createGrid } from '../grid';
import type { createKits } from '../kits';
import { safeArea } from '../layout';
import type { LegoUi } from '../legoUiState';
import { kindLabel, lookOf, partDefinition, partStretch } from '../parts';
import type { CatalogTarget } from '../PartsTray';
import type { WorkspaceId, Workspaces } from '../workspaces';
import {
  semanticBoardId,
  semanticOverlayId,
  semanticPanelId,
  semanticPartId,
  type SemanticNode,
  type SemanticTree
} from './semanticTree';

declare global {
  var __paintLegoDebug: LegoDebugApi | undefined;
}

/** Exposes this mounted studio until disposal, then restores any previously mounted studio. */
export function installLegoDebugSurface(host: LegoDebugHost): LegoDebugApi {
  const lifetime = new AbortController();
  const getUiState = () => untrack(() => buildUiState(host), false);
  const api: LegoDebugApi = {
    getUiState,
    hitTest: (point) => untrack(() => hitTest(host, point), false),
    async act(action) {
      if (lifetime.signal.aborted) {
        return fail('disposed', 'The LEGO debug surface has been disposed.');
      }

      const result = await untrack(() => executeAction(host, action), false);
      if (!result.ok) {
        return { ...result, state: lifetime.signal.aborted ? undefined : getUiState() };
      }

      const { waitForReady, ...outcome } = result;
      const settled = await settle(waitForReady, lifetime.signal);
      return lifetime.signal.aborted
        ? fail('disposed', 'The LEGO debug surface was disposed during action.')
        : { ...outcome, settled, state: getUiState() };
    }
  };

  installedSurfaces.push(api);
  globalThis.__paintLegoDebug = api;
  onCleanup(() => {
    lifetime.abort();
    installedSurfaces.splice(installedSurfaces.indexOf(api), 1);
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
}

/** Dev-only wire API for inspection and control of the mounted LEGO studio. */
export type LegoDebugApi = {
  /**
   * Reads an untracked snapshot. Part rectangles describe the target layout during the 120 ms move and resize
   * transitions. Await the relevant animations' `finished` promises before comparing rendered bounds.
   */
  getUiState(): LegoUiState;
  /** Finds the registered node under a client point in browser paint order. */
  hitTest(point: Point): LegoUiHitTestResult;
  /**
   * Runs the component action, gesture or operator and returns its failure or the resulting UI state.
   * Overlay open/close and edit-mode requests poll DOM readiness for up to five seconds and report `ready` when
   * observed. Layout actions and readiness timeouts report `layout` after flushing and yielding a frame when
   * available. CSS transitions may still be running.
   */
  act(action: LegoUiAction): Promise<LegoUiActionResult>;
};

/** Live studio resources used to project layout and route requests to the mounted UI. */
export type LegoDebugHost = {
  session: PaintSession;
  tree: SemanticTree;
  workspaces: Workspaces;
  grid: ReturnType<typeof createGrid>;
  kits: Pick<ReturnType<typeof createKits>, 'findSame'>;
  boardControls: () => BoardControls | undefined;
  ui: () => LegoUi;
  closeTopmost: () => void;
};

/** JSON snapshot of the studio, including the descriptors and operations of its mounted nodes. */
export type LegoUiState = ReturnType<typeof buildUiState>;
/** Board grid dimensions and viewport geometry in client CSS pixels. */
export type LegoUiBoardGeometry = LegoUiState['board'];
/** A client rectangle measured in CSS pixels. */
export type LegoUiRect = Rect;
/** Position and span in grid cells relative to the panel origin. */
export type LegoUiCellRect = Cell & Span;

type PanelFlags = {
  floating: boolean;

  /** Whether this record contains a corner-anchored tile. */
  pinned: boolean;
  /** Whether the current board layout includes this panel and its parts. */
  visible: boolean;
  owner?: string;
  /** ID of the ready or saved kit matching this panel layout. */
  kit?: string;
};

/** A placed panel. Hidden folder panels have no client rectangle or origin. */
export type LegoUiPanel = PanelFlags & {
  id: string;
  rect: Rect | null;
  origin: Point | null;
  bounds: LegoUiCellRect;
  partIds: string[];
};

/** A part uses its rendered span when visible and its stored span inside a closed folder. */
export type LegoUiPart = PanelFlags & {
  id: string;
  panelId: string;
  kind: string;
  label: string;
  cell: LegoUiCellRect;
  rect: Rect | null;
  look: string | null;
  faceMode: FaceMode;
  selected: boolean;
  carried: boolean;
};

/** Overlay names reported in the studio snapshot. */
export type LegoUiOverlayType =
  | 'editBar'
  | 'discardCapsule'
  | 'spawnMenu'
  | 'fileMenu'
  | 'popup'
  | 'catalog'
  | 'abrViewer'
  | 'brushPanel';
/** An open overlay with client bounds and kind-specific properties, listed in paint order. */
export type LegoUiOverlay = {
  name: LegoUiOverlayType;
  kind: 'bar' | 'menu' | 'popup' | 'modal';
  rect: Rect | null;
  props: Record<string, unknown>;
};

type Hit = { hit: true; point: Point; local: Point; nodeId: string };
export type LegoUiHitTestResult =
  | (Hit & { target: 'overlay'; overlay: LegoUiOverlay })
  | (Hit & { target: 'part'; partId: string; panelId: string; kind: string; cell: Cell; rect: Rect })
  | (Hit & { target: 'panel'; panelId: string; cell: Cell; rect: Rect })
  | (Hit & { target: 'board'; rect: Rect })
  | { hit: false; target: 'none'; point: Point; local: null };

/** Targets accepted by openOverlay and closeOverlay, including folders and layout edit mode. */
export type LegoUiOverlayName =
  Exclude<LegoUiOverlayType, 'editBar' | 'discardCapsule'> | 'swatchPanel' | 'editLayout';
/** UI commands. Invoke accepts positional arguments for an operation listed on a mounted node. */
export type LegoUiAction =
  | { type: 'invoke'; nodeId: string; op: string; args?: readonly unknown[] }
  | {
      type: 'openOverlay';
      overlay: LegoUiOverlayName;
      target?: CatalogTarget;
      at?: Point;
      partId?: string;
      partKind?: string;
      /** The page of the brush panel; its library by default. */
      page?: 'library' | 'settings' | 'pen';
      measure?: boolean;
    }
  | { type: 'closeOverlay'; overlay?: LegoUiOverlayName }
  | { type: 'setEditing'; editing: boolean }
  /** A single ID taps the part, including its folder toggle. Null clears the selection. */
  | { type: 'selectPart'; partId: string | null; partIds?: undefined }
  /** Replaces the selection without tapping any part, even when the array contains one ID. */
  | { type: 'selectPart'; partIds: readonly string[]; partId?: string | null }
  | { type: 'movePart'; partId: string; panelId?: string; cell: Cell; span?: Span }
  | { type: 'resizePart'; partId: string; span: Span }
  | { type: 'spawnPart'; kind: string; panelId?: string; cell?: Cell; span?: Span }
  | { type: 'removePart'; partId: string }
  | { type: 'switchWorkspace'; workspaceId: WorkspaceId };

/** Wire error codes for malformed commands, unavailable targets, refused actions and handler failures. */
export type LegoUiErrorCode =
  | Extract<BoardGestureResult, { ok: false }>['error']['code']
  | 'unknown_action' | 'unknown_overlay' | 'unknown_workspace' | 'handler_failed' | 'disposed';
export type LegoUiActionError = { code: LegoUiErrorCode; message: string };
export type LegoUiSettledMode = 'ready' | 'layout';

type Created = Extract<BoardGestureResult, { ok: true }>;
export type LegoUiActionResult =
  | (Created & { settled: LegoUiSettledMode; state: LegoUiState })
  | { ok: false; error: LegoUiActionError; state?: LegoUiState };

function buildUiState(host: LegoDebugHost) {
  const { tree, grid, workspaces } = host;
  const debug = host.boardControls()?.debug;
  const board = debug?.shown() ?? workspaces.board.board();
  const viewport = debug?.view() ?? { left: 0, top: 0, ...host.session.host.size() };
  const editing = host.ui().layout === 'editing';
  const pitch = grid.pitch();
  const area = debug?.boardSafeArea() ?? safeArea(pitch, board, viewport, partStretch);
  const toClient = (rect: Rect): Rect => ({ ...rect, left: viewport.left + rect.left, top: viewport.top + rect.top });
  const selectionRect = debug?.boardSelectionRect();
  const selected = debug?.selection();

  const faceMode = host.session.host.developer.faceMode();
  const presets = host.session.tools.library.presets();
  const panels: LegoUiPanel[] = [];
  const parts: LegoUiPart[] = [];
  // The visible layout includes stretched tiles and temporary folders. Closed folders live on the board.
  const visible = new Map(debug?.visible().map(({ panel }) => [panel.id, panel]));
  for (const panel of [...visible.values(), ...board.panels.filter(({ id }) => !visible.has(id))]) {
    const node = tree.byId(semanticPanelId(panel.id));
    const kit = host.kits.findSame(panel.parts, panel.floating)?.id;
    const flags = {
      floating: !!panel.floating,
      visible: visible.has(panel.id),
      pinned: panel.parts.some(p=>p.placement && 'corner' in p.placement),
      ...(panel.owner !== undefined && { owner: panel.owner }),

      ...(kit && { kit })
    };
    const bounds = partsBounds(panel.parts);
    panels.push({
      ...flags,
      id: panel.id,
      rect: node?.fallbackRect?.() ?? null,
      origin: node ? (node.meta().origin as Point) : null,
      bounds: { ...bounds, column: bounds.column || 0, row: bounds.row || 0 },
      partIds: panel.parts.map(({ id }) => id)
    });
    for (const part of panel.parts) {
      const tile = tree.byId(semanticPartId(part.id));
      parts.push({
        ...flags,
        id: part.id,
        panelId: panel.id,
        kind: part.kind,
        label: tile?.name() ?? kindLabel(part.kind, presets),
        cell: { column: part.cell.column || 0, row: part.cell.row || 0, ...part.span },
        rect: tile?.fallbackRect?.() ?? null,
        look: lookOf(part, grid.room(part.span)) ?? null,
        faceMode,
        selected: editing && !!selected?.has(part.id),
        carried: !!debug?.isCarried(part.id)
      });
    }
  }

  const active = workspaces.active();
  const available = workspaces.list().map(({ id, name }) => ({ id, name, edited: workspaces.edited(id) }));
  const current = available.find(({ id }) => id === active) ?? available[0]!;
  return {
    board: {
      cellSize: grid.cell(),
      cellGap,
      pitch,
      panelPadding,
      /** Whole grid columns that fit inside the viewport at the current pitch. */
      columns: Math.floor((viewport.width + cellGap) / pitch),
      /** Whole grid rows that fit inside the viewport at the current pitch. */
      rows: Math.floor((viewport.height + cellGap) / pitch),
      viewport,
      safeArea: toClient(area)
    },
    panels,
    parts,
    editing,
    workspace: { ...current, id: active, available },
    overlays: tree
      .list('overlay')
      .sort((a, b) => tier(a) - tier(b))
      .map(projectOverlay),
    nodes: tree.list().map((node) => ({
      id: node.id,
      nodeKind: node.nodeKind,
      parentId: node.parentId ?? null,
      role: node.role,
      name: node.name(),
      meta: node.meta(),
      property: node.property?.() ?? null,
      actions: Object.keys(node.actions)
    })),
    selection: {
      partIds: [...(selected ?? [])],
      rect: selectionRect ? toClient(selectionRect) : null,
      sizablePartId: debug?.sizable()?.part.id ?? null,
      openPanelOwner: host.ui().openPanel ?? null
    },
    focus: { activeElement: describeActiveElement(tree) },
    theme: readTheme(debug?.layer(), grid.cell(), faceMode),
    executionMode: readExecutionMode(host.session.document.engine)
  };
}

function projectOverlay(node: SemanticNode): LegoUiOverlay {
  const { overlay, kind, ...props } = node.meta();
  return { name: overlay as LegoUiOverlayType, kind: kind as LegoUiOverlay['kind'], rect: nodeRect(node), props };
}

function hitTest(host: LegoDebugHost, point: Point): LegoUiHitTestResult {
  const { tree } = host;
  const miss = { hit: false, target: 'none', local: null } as const;
  if (!validPoint(point)) {
    const x = typeof point?.x === 'number' ? point.x : NaN;
    const y = typeof point?.y === 'number' ? point.y : NaN;
    return { ...miss, point: { x, y } };
  }

  for (const node of hitCandidates(tree, point)) {
    const rect = nodeRect(node);
    if (!rect) {
      continue;
    }

    const local = { x: point.x - rect.left, y: point.y - rect.top };
    const hit = { hit: true, point, local, nodeId: node.id } as const;
    if (node.nodeKind === 'board') {
      return { ...hit, target: 'board', rect };
    }
    if (node.nodeKind === 'overlay') {
      const overlay = projectOverlay(node);
      if (!overlay.props.away && !overlay.props.hidden) {
        return { ...hit, target: 'overlay', overlay };
      }
      continue;
    }

    const panel = node.parentId && node.nodeKind === 'part' ? tree.byId(node.parentId) : node;
    if (panel) {
      const { origin, panelId } = panel.meta() as { origin: Point; panelId: string };
      const cell = {
        column: Math.floor((point.x - origin.x) / host.grid.pitch()),
        row: Math.floor((point.y - origin.y) / host.grid.pitch())
      };
      if (node.nodeKind === 'part') {
        const { partId, kind } = node.meta() as { partId: string; kind: string };
        return { ...hit, target: 'part', panelId, partId, kind, cell, rect };
      }
      return { ...hit, target: 'panel', panelId, cell, rect };
    }
  }
  return { ...miss, point };
}

/** The browser supplies paint order. In a layoutless DOM, each panel and its children share a stacking tier. */
function* hitCandidates(tree: SemanticTree, point: Point) {
  if (typeof document.elementsFromPoint === 'function') {
    for (const element of document.elementsFromPoint(point.x, point.y)) {
      const node = tree.closest(element);
      if (node) {
        yield node;
      }
    }
  } else {
    const layers = [...tree.list('panel'), ...tree.list('overlay')].reverse().sort((a, b) => tier(b) - tier(a));
    for (const layer of layers) {
      for (const node of [...tree.children(layer.id).reverse(), layer]) {
        if (insideRect(point, nodeRect(node) ?? undefined)) {
          yield node;
        }
      }
    }
  }

  // In live mode pointer events pass through the bare board to the drawing underneath.
  const board = tree.byId(semanticBoardId);
  if (board && insideRect(point, nodeRect(board) ?? undefined)) {
    yield board;
  }
}

function tier(node: SemanticNode) {
  return node.zTier?.() ?? 0;
}

function nodeRect(node: SemanticNode): Rect | null {
  const rect = node.rect ? node.rect() : node.element()?.getBoundingClientRect();
  if (rect && rect.width > 0 && rect.height > 0) {
    const { left, top, width, height } = rect;
    return { left, top, width, height };
  }
  return node.fallbackRect?.() ?? null;
}

type Outcome = (Created & { waitForReady?: () => boolean }) | { ok: false; error: LegoUiActionError };

/** Routes the wire action to the same operator, component handler or gesture as the UI. */
async function executeAction(host: LegoDebugHost, action: LegoUiAction): Promise<Outcome> {
  if (typeof action?.type !== 'string') {
    return fail('invalid_action', 'Expected a UI action with a string type.');
  }

  const { tree } = host;
  const overlay = (name: string) => tree.byId(semanticOverlayId(name));
  const debug = host.boardControls()?.debug;
  const gestures = debug && createBoardDebugGestures(debug);
  const unmounted = () => fail('precondition_failed', 'Board controls are not mounted.');

  switch (action.type) {
    case 'invoke': {
      if (!named(action.nodeId) || !named(action.op) || (action.args !== undefined && !Array.isArray(action.args))) {
        return fail('invalid_action', 'Invoke requires nodeId, op and optional positional args.');
      }
      const openModals = host.ui().modals.map(({ kind }) => kind);
      const outcome = await invoke(tree.byId(action.nodeId), action.op, action.args);
      if (!outcome.ok) {
        return outcome;
      }

      const opened = host.ui().modals.filter(({ kind }) => !openModals.includes(kind));
      if (opened.length) {
        return { ok: true, waitForReady: () => opened.every(({ kind }) => overlay(kind)?.ready?.()) };
      }
      return outcome;
    }
    case 'switchWorkspace':
      if (!named(action.workspaceId)) {
        return fail('invalid_action', 'Expected a workspace ID.');
      }
      if (!host.workspaces.list().some(({ id }) => id === action.workspaceId)) {
        return fail('unknown_workspace', `Unknown workspace "${action.workspaceId}".`);
      }
      return dispatch('workspace.switch', { id: action.workspaceId });
    case 'setEditing':
      if (typeof action.editing !== 'boolean') {
        return fail('invalid_action', 'Expected a boolean editing flag.');
      }
      return setEditing(action.editing);
    case 'openOverlay':
      return open(action);
    case 'closeOverlay':
      return close(action.overlay);
    case 'selectPart':
      if (
        action.partIds !== undefined ? !Array.isArray(action.partIds) : action.partId !== null && !named(action.partId)
      ) {
        return fail('invalid_action', 'Expected partIds or one partId or null.');
      }
      return gestures?.select(action.partIds !== undefined ? action.partIds : action.partId) ?? unmounted();
    case 'movePart':
      return gestures?.move(action.partId, action) ?? unmounted();
    case 'resizePart':
      return gestures?.resize(action.partId, action.span) ?? unmounted();
    case 'spawnPart':
      return gestures?.spawn(action.kind, action) ?? unmounted();
    case 'removePart':
      if (!named(action.partId)) {
        return fail('invalid_action', 'Expected one part ID.');
      }
      return gestures?.remove(action.partId) ?? unmounted();
    default:
      return fail('unknown_action', `Unknown UI action "${(action as { type: string }).type}".`);
  }

  async function dispatch(id: string, params?: unknown, waitForReady?: () => boolean): Promise<Outcome> {
    const result = await host.session.commands.operators.dispatch(id, params, { source: 'debug' });
    return result.status === 'committed'
      ? { ok: true, waitForReady }
      : fail('precondition_failed', result.reason);
  }

  function setEditing(editing: boolean) {
    const operator = editing ? 'studio.editLayout' : 'studio.exitEdit';
    return dispatch(operator, undefined, () => (host.ui().layout === 'editing') === editing);
  }

  async function open(request: Extract<LegoUiAction, { type: 'openOverlay' }>): Promise<Outcome> {
    const { overlay: name, at, partId, partKind, measure, page = 'library' } = request;
    if (
      !named(name) ||
      (at !== undefined && !validPoint(at)) ||
      (partId !== undefined && !named(partId)) ||
      (partKind !== undefined && !named(partKind)) ||
      (measure !== undefined && typeof measure !== 'boolean') ||
      !['library', 'settings', 'pen'].includes(page)
    ) {
      return fail('invalid_action', 'Invalid overlay name, part, point or pen option.');
    }

    const ready = () => {
      const popups: Partial<Record<string, LegoUiOverlayType>> = { 'action:file': 'fileMenu', 'action:brushes': 'brushPanel' };
      const node = overlay((name === 'popup' && popups[partKind ?? '']) || name);
      return !!node && (node.ready?.() ?? true);
    };
    switch (name) {
      case 'editLayout':
        return setEditing(true);
      case 'catalog': {
        const target = request.target === undefined ? 'parts' : request.target;
        if (target !== 'parts' && target !== 'interface') {
          return fail('invalid_action', 'Catalog target must be parts or interface.');
        }
        return target === 'interface'
          ? dispatch('studio.openOptions', undefined, ready)
          : dispatch('studio.openCatalog', { target }, ready);
      }
      case 'brushPanel':
        if (page === 'library' && !measure) {
          return open({ type: 'openOverlay', overlay: 'popup', partKind: 'action:brushes' });
        }

        return page === 'pen' || measure
          ? dispatch('studio.openPen', { measure: !!measure }, ready)
          : dispatch('studio.openBrushEditor', undefined, ready);
      case 'abrViewer':
        return dispatch('studio.openAbrViewer', undefined, ready);
      case 'spawnMenu': {
        if (!debug) {
          return unmounted();
        }
        if (debug.isBusy()) {
          return fail('busy', 'Cannot open the spawn menu during a board gesture.');
        }
        const area = debug.boardSafeArea();
        const view = debug.view();
        const point = at ?? { x: view.left + area.left + area.width / 2, y: view.top + area.top + area.height / 2 };
        return invoke(tree.byId(semanticBoardId), 'openSpawnMenu', [point], ready);
      }
      case 'fileMenu':
      case 'swatchPanel':
      case 'popup':
        break;
      default:
        return fail('unknown_overlay', `Unknown overlay "${name}".`);
    }

    const board = host.workspaces.board.latest();
    const found = partId ? findPart(board, partId) : undefined;
    if (partId && !found) {
      return fail('unknown_part', `Unknown part "${partId}".`);
    }
    const tile = partId ? tree.byId(semanticPartId(partId)) : undefined;
    if (name === 'swatchPanel') {
      if (!partId) {
        return fail('invalid_action', 'Opening a swatch panel requires a part ID.');
      }
      const boardNode = tree.byId(semanticBoardId);
      const folderReady = () =>
        host.ui().openPanel === partId && tree.list('panel').some((panel) => panel.meta().owner === partId);
      if (!tile || !Object.hasOwn(tile.actions, 'togglePanel')) {
        return fail('precondition_failed', `Part "${partId}" has no reachable swatch panel.`);
      }

      if (debug?.editing() && host.ui().openPanel !== partId) {
        const tap = gestures?.select(partId) ?? unmounted();
        if (!tap.ok || host.ui().openPanel === partId) {
          return tap.ok ? { ok: true, waitForReady: folderReady } : tap;
        }
        // Tapping an ancestor closes its folder. Reopen it as the requested innermost owner.
      }
      return invoke(boardNode, 'openPanel', [partId], folderReady);
    }

    const kind = name === 'fileMenu' ? 'action:file' : partKind;
    if (kind) {
      if (!partDefinition(kind)) {
        return fail('unknown_kind', `Unknown part kind "${kind}".`);
      }
      const target = partId
        ? tile
        : tree.list('part').find((node) => {
            const meta = node.meta();
            return meta.kind === kind && !meta.invalid;
          });
      const meta = target?.meta();
      if (debug?.editing() || meta?.kind !== kind || !meta.hasPopup || meta.invalid) {
        return fail('precondition_failed', `No live "${kind}" part available to open its popup.`);
      }
      return invoke(target, 'openPopup', [], ready);
    }

    if (!partId) {
      return fail('invalid_action', 'Opening a popup requires a part kind or selected part ID.');
    }
    if (debug?.isBusy()) {
      return fail('busy', 'Cannot open the look chooser during a board gesture.');
    }
    if (debug?.sizable()?.part.id !== partId) {
      return fail('precondition_failed', 'Select the part alone to choose its look.');
    }
    return invoke(overlay('editBar'), 'openLooks', [], ready);
  }

  function close(name?: LegoUiOverlayName): Outcome | Promise<Outcome> {
    if (name === undefined) {
      const closable = tree.list('overlay').filter((node) => Object.hasOwn(node.actions, 'close'));
      const top = closable.sort((a, b) => tier(b) - tier(a))[0];
      // Escape closes an open folder before leaving edit mode, even when the edit toolbar is visible.
      if (top && top.id !== semanticOverlayId('editBar')) {
        return invoke(top, 'close', [], () => !tree.byId(top.id));
      }
      const { openPanel, layout } = host.ui();
      host.closeTopmost();
      if (openPanel !== undefined || layout === 'editing') {
        return { ok: true, waitForReady: () => host.ui().layout !== layout || host.ui().openPanel !== openPanel };
      }
      return { ok: true };
    }
    if (!named(name)) {
      return fail('invalid_action', 'Expected an overlay name.');
    }
    switch (name) {
      case 'editLayout':
        return setEditing(false);
      case 'swatchPanel':
        return invoke(tree.byId(semanticBoardId), 'openPanel', [undefined], () => host.ui().openPanel === undefined);
      case 'catalog':
      case 'brushPanel':
      case 'abrViewer':
      case 'spawnMenu':
      case 'fileMenu':
      case 'popup': {
        const node = overlay(name) ?? (name === 'popup' ? overlay('fileMenu') : undefined);
        return node ? invoke(node, 'close', [], () => !tree.byId(node.id)) : { ok: true, waitForReady: () => true };
      }
      default:
        return fail('unknown_overlay', `Unknown overlay "${name}".`);
    }
  }
}

async function invoke(
  node: SemanticNode | undefined,
  op: string,
  args: readonly unknown[] = [],
  waitForReady?: () => boolean
): Promise<Outcome> {
  if (!node) {
    return fail('precondition_failed', 'The requested semantic node is not mounted.');
  }
  const actions = node.actions;
  if (!Object.hasOwn(actions, op)) {
    return fail('invalid_action', `Node "${node.id}" has no "${op}" action.`);
  }
  try {
    const result = await actions[op]!(...(args as never[]));
    if (result && typeof result === 'object' && 'status' in result && result.status !== 'committed') {
      const reason = 'reason' in result && typeof result.reason === 'string' ? result.reason : String(result.status);
      return fail('precondition_failed', reason);
    }
    return result === false
      ? fail('precondition_failed', `Node "${node.id}" refused "${op}".`)
      : { ok: true, waitForReady };
  } catch (error) {
    return fail('handler_failed', error instanceof Error ? error.message : String(error));
  }
}

function fail(code: LegoUiErrorCode, message: string) {
  return { ok: false, error: { code, message } } as const;
}

function named(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function validPoint(point: Point) {
  return Number.isFinite(point?.x) && Number.isFinite(point?.y);
}

/** Polls lazy overlay readiness between frames and stops immediately on owner disposal. */
async function settle(ready: (() => boolean) | undefined, signal: AbortSignal): Promise<LegoUiSettledMode> {
  const deadline = Date.now() + 5000;
  do {
    flush();
    await Promise.resolve();
    const settled = ready && untrack(ready, false);
    if (!signal.aborted && typeof requestAnimationFrame === 'function') {
      await new Promise<void>((resolve) => {
        const frame = requestAnimationFrame(() => {
          signal.removeEventListener('abort', abort);
          resolve();
        });
        const abort = () => {
          cancelAnimationFrame(frame);
          resolve();
        };
        signal.addEventListener('abort', abort, { once: true });
      });
    }
    flush();
    if (settled) {
      return 'ready';
    }
  } while (ready && !signal.aborted && Date.now() < deadline);
  return 'layout';
}

function describeActiveElement(tree: SemanticTree) {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body || active === document.documentElement) {
    return null;
  }
  const node = tree.closest(active);
  return {
    tag: active.tagName.toLowerCase(),
    role: active.getAttribute('role'),
    ariaLabel: active.getAttribute('aria-label'),
    partId: node?.nodeKind === 'part' ? (node.meta().partId as string) : null
  };
}

function readTheme(boardLayer: HTMLElement | undefined, cellSize: number, faceMode: FaceMode) {
  const editor = boardLayer?.closest<HTMLElement>('[style*="--lego-cell"]') ?? boardLayer?.parentElement;
  const declared = editor?.dataset.theme;
  const computedScheme = editor && typeof getComputedStyle === 'function' ? getComputedStyle(editor).colorScheme : '';
  const colorScheme: 'light' | 'dark' = declared === 'dark' || computedScheme.trim() === 'dark' ? 'dark' : 'light';

  return { name: declared ?? colorScheme, colorScheme, faceMode, plateRadius: plateRadius(cellSize) };
}

function readExecutionMode(engine: PaintSession['document']['engine']): ExecutionMode | null {
  try {
    return engine.mode();
  } catch {
    return null;
  }
}

const installedSurfaces: LegoDebugApi[] = [];

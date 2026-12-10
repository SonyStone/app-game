// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { ok } from 'neverthrow';
import { createEffect, createRoot, flush, untrack } from 'solid-js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaintDebugHost } from '../../../features/debug';
import type { EngineCommand, EngineHandlers } from '../../../features/engine';
import { settingsKeys, settingsStorageName } from '../../../shared/settings/settingsStore';
import type { Board } from '../board';
import { joinDelay, reorderDelay } from '../boardView/boardInteraction';
import { createBoardInteraction, type BoardInteractionOptions } from '../boardView/createBoardInteraction';
import { LegoStudio } from '../LegoStudio';
import type { LegoDebugApi, LegoUiAction, LegoUiState } from './legoDebug';

const boardStorageName = settingsStorageName(settingsKeys.workspace.board);
const choiceStorageName = settingsStorageName(settingsKeys.workspace.choice);

vi.mock('@app-game/paint-core/preview/client', () => ({
  attachStrokePreview: () => ({ update: vi.fn(), pause: vi.fn(), dispose: vi.fn() })
}));

vi.mock('../../../features/engine/openPaintTransport', () => ({
  openPaintTransport: (_mode: unknown, _canvas: unknown, _init: unknown, handlers: EngineHandlers) =>
    ok({
      post: vi.fn((command: EngineCommand) => {
        if (command.type === 'dispose') {
          queueMicrotask(() => handlers.message({ type: 'disposed' }));
        }

        return ok();
      }),
      close: vi.fn()
    })
}));

const activeMounts: { dispose: () => void; host: HTMLElement }[] = [];

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  window.matchMedia ??= (query: string) =>
    Object.assign(new EventTarget(), {
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {}
    }) satisfies MediaQueryList;
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1280);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        untrack(() =>
          this.callback(
            [{ target, isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver
          )
        );
      }
      unobserve() {}
      disconnect() {}
    }
  );
});

afterEach(() => {
  unmountAllStudios();
  delete globalThis.__paintLegoDebug;
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function unmountAllStudios() {
  while (activeMounts.length > 0) {
    const entry = activeMounts.pop()!;
    entry.dispose();
    entry.host.remove();
  }

  flush();
}

function mountStudio(withDebugHost = true) {
  const host = document.createElement('div');
  document.body.append(host);
  const dispose = render(
    () =>
      withDebugHost ? (
        <PaintDebugHost value={true}>
          <LegoStudio />
        </PaintDebugHost>
      ) : (
        <LegoStudio />
      ),
    host
  );
  flush();
  const handle = {
    host,
    dispose: () => {
      const index = activeMounts.indexOf(handle);
      if (index !== -1) {
        activeMounts.splice(index, 1);
      }

      dispose();
      host.remove();
      flush();
    }
  };
  activeMounts.push(handle);
  return handle;
}

function storeCustomBoard(board: Board) {
  localStorage.setItem(boardStorageName, JSON.stringify({ version: 5, board }));
  localStorage.setItem(choiceStorageName, JSON.stringify({ version: 1, active: 'custom' }));
}

function debugApi(): LegoDebugApi {
  expect(globalThis.__paintLegoDebug).toBeDefined();
  return globalThis.__paintLegoDebug!;
}

function sendPointer(target: EventTarget, type: string, x: number, y: number, pointerId = 1) {
  const event = new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  target.dispatchEvent(event);
  flush();
}

/** Projects board layout to id-independent panel/part shapes for comparing user-gesture vs `act()` outcomes. */
function normalizeBoardGeometry(state: LegoUiState) {
  return state.panels
    .map((panel) => ({
      floating: panel.floating,
      dock: panel.dock ?? null,
      visible: panel.visible,
      parts: state.parts
        .filter((part) => part.panelId === panel.id)
        .map((part) => ({
          kind: part.kind,
          cell: part.cell,
          look: part.look
        }))
        .sort((a, b) =>
          a.cell.row !== b.cell.row
            ? a.cell.row - b.cell.row
            : a.cell.column !== b.cell.column
              ? a.cell.column - b.cell.column
              : a.kind.localeCompare(b.kind)
        )
    }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

describe('LEGO debug surface installation, overlapping mounts, and disposal', () => {
  it('installs on globalThis.__paintLegoDebug only inside PaintDebugHost and cleans up on disposal', async () => {
    const plain = mountStudio(false);
    expect(globalThis.__paintLegoDebug).toBeUndefined();
    plain.dispose();

    const mounted = mountStudio(true);
    const api = debugApi();
    expect(typeof api.getUiState).toBe('function');
    expect(typeof api.hitTest).toBe('function');
    expect(typeof api.act).toBe('function');

    mounted.dispose();
    expect(globalThis.__paintLegoDebug).toBeUndefined();

    const afterDispose = await api.act({ type: 'setEditing', editing: true });
    expect(afterDispose.ok).toBe(false);
    if (!afterDispose.ok) {
      expect(afterDispose.error.code).toBe('disposed');
    }
  });

  it('restores the previous live studio when overlapping mounts dispose in either order (Finding 10)', async () => {
    // Order 1: dispose newer mount first -> older studio regains globalThis.__paintLegoDebug.
    const first = mountStudio(true);
    const firstApi = debugApi();
    const second = mountStudio(true);
    const secondApi = debugApi();
    expect(secondApi).not.toBe(firstApi);
    expect(globalThis.__paintLegoDebug).toBe(secondApi);

    second.dispose();
    expect(globalThis.__paintLegoDebug).toBe(firstApi);
    const firstStillWorks = await firstApi.act({ type: 'setEditing', editing: true });
    expect(firstStillWorks.ok).toBe(true);

    first.dispose();
    expect(globalThis.__paintLegoDebug).toBeUndefined();

    // Order 2: dispose older mount first -> newer studio keeps globalThis.__paintLegoDebug until disposed.
    const older = mountStudio(true);
    const newer = mountStudio(true);
    const newerApi = debugApi();

    older.dispose();
    expect(globalThis.__paintLegoDebug).toBe(newerApi);
    const newerStillWorks = await newerApi.act({ type: 'setEditing', editing: true });
    expect(newerStillWorks.ok).toBe(true);

    newer.dispose();
    expect(globalThis.__paintLegoDebug).toBeUndefined();
  });

  it('keeps board interaction debug accessors behind a single `debug` field without top-level dispatch/setSelected (Finding 8)', () => {
    createRoot((dispose) => {
      const board: Board = { panels: [] };
      const interaction = createBoardInteraction({
        board: { board: () => board, latest: () => board, set: () => {}, reset: () => {} },
        workspaces: () => undefined,
        kits: {} as BoardInteractionOptions['kits'],
        session: { host: { size: () => ({ width: 800, height: 600 }) } } as unknown as BoardInteractionOptions['session'],
        editing: () => false,
        catalog: () => undefined,
        openPanel: () => undefined,
        onOpenPanel: () => {},
        onCloseCatalog: () => {}
      });
      expect('dispatch' in interaction).toBe(false);
      expect('setSelected' in interaction).toBe(false);
      expect('layer' in interaction).toBe(false);
      expect('editBar' in interaction).toBe(false);
      expect('discardZone' in interaction).toBe(false);
      expect(interaction.debug).toBeDefined();
      expect('editBarRect' in interaction.debug!).toBe(false);
      expect(typeof interaction.debug?.dispatch).toBe('function');
      expect(typeof interaction.debug?.setSelected).toBe('function');
      expect(typeof interaction.debug?.isBusy).toBe('function');
      dispose();
    });
  });
});

describe('getUiState snapshot after real interactions', () => {
  it('returns a JSON-serializable snapshot with grid geometry, placed parts, workspace, theme, and execution mode', () => {
    mountStudio();
    const state = debugApi().getUiState();

    expect(JSON.parse(JSON.stringify(state))).toEqual(state);

    // Independently enumerate mounted `[data-part]` DOM nodes and verify exact visibility parity.
    const domPartIds = [...document.querySelectorAll<HTMLElement>('[data-part]')].map((el) => el.dataset.part).sort();
    const visibleApiPartIds = state.parts
      .filter((part) => part.visible)
      .map((part) => part.id)
      .sort();
    expect(visibleApiPartIds).toEqual(domPartIds);

    expect(state.workspace.id).toBe('photoshop');
    expect(state.workspace.name).toBe('Photoshop-like');
    expect(state.workspace.available.map((entry) => entry.id)).toEqual(['photoshop', 'procreate', 'custom']);
    expect(state.editing).toBe(false);
    expect(state.board.cellSize).toBe(32);
    expect(state.board.cellGap).toBe(4);
    expect(state.board.pitch).toBe(36);
    expect(state.board.viewport).toEqual({ left: 0, top: 0, width: 1280, height: 800 });
    expect(state.board.columns).toBe(Math.floor((1280 + 4) / 36));
    expect(state.board.rows).toBe(Math.floor((800 + 4) / 36));
    expect(state.board.safeArea.width).toBeLessThan(1280);
    expect(state.theme.faceMode).toBe('dom');
    expect(['worker', 'main']).toContain(state.executionMode);

    const dockedTools = state.panels.find((panel) => panel.id === 'ps-tools');
    expect(dockedTools).toMatchObject({ dock: 'left', pinned: true, visible: true, floating: false });

    const sizePart = state.parts.find((part) => part.id === 'ps-size');
    expect(sizePart).toMatchObject({
      panelId: 'ps-options',
      kind: 'value:size',
      look: 'number',
      faceMode: 'dom',
      visible: true,
      selected: false
    });
    expect(sizePart?.rect?.width).toBe(3 * 36 - 4 + 2);
    expect(sizePart?.rect?.height).toBe(32);
  });

  it('discovers mounted node operations and invokes them with positional arguments', async () => {
    mountStudio();
    const api = debugApi();
    const board = api.getUiState().nodes.find((node) => node.nodeKind === 'board')!;
    expect(board.actions).toContain('openCatalog');
    const opened = await api.act({ type: 'invoke', nodeId: board.id, op: 'openCatalog', args: ['interface'] });
    expect(opened.ok && opened.settled).toBe('ready');
    expect(opened.ok && opened.state.overlays).toContainEqual(expect.objectContaining({ name: 'catalog', props: { target: 'interface', away: false } }));
    const closed = await api.act({ type: 'invoke', nodeId: 'overlay:catalog', op: 'close' });
    expect(closed.ok && closed.state.overlays).toEqual([]);
    expect(await api.act({ type: 'invoke', nodeId: 'overlay:catalog', op: 'close' })).toMatchObject({ ok: false, error: { code: 'precondition_failed' } });
    expect(await api.act({ type: 'invoke', nodeId: board.id, op: 'constructor' })).toMatchObject({ ok: false, error: { code: 'invalid_action' } });
  });

  it('refuses unreachable part actions and panel owners before changing the board', async () => {
    const tile = (id: string, kind: string, column: number) => ({
      id, kind, cell: { column, row: 0 }, span: { columns: 1, rows: 1 }
    });
    storeCustomBoard({
      panels: [
        { id: 'main', at: { x: 0, y: 0 }, parts: [
          tile('undo', 'action:undo', 0), tile('file', 'action:file', 1), tile('outer', 'color:swatch', 2),
          { ...tile('invalid', 'action:file', 3), span: { columns: 1.5, rows: 1 } }
        ] },
        { id: 'outer-panel', owner: 'outer', at: { x: 0, y: 0 }, parts: [tile('inner', 'color:swatch', 0)] }
      ]
    });
    mountStudio();
    const api = debugApi();
    const invoke = (nodeId: string, op: string, ...args: unknown[]) => api.act({ type: 'invoke', nodeId, op, args });
    const absent = { ok: false, error: { code: 'invalid_action' } };
    const refused = { ok: false, error: { code: 'precondition_failed' } };
    expect(await invoke('part:file', 'onPopup', {}, { kind: 'note' })).toMatchObject(absent);
    expect(await invoke('part:file', 'openPopup', { kind: 'looks', id: 'undo' })).toMatchObject(refused);
    expect(await invoke('part:invalid', 'openPopup')).toMatchObject(absent);
    expect(await invoke('part:undo', 'openPopup')).toMatchObject(absent);
    expect(api.getUiState().overlays).toEqual([]);

    await api.act({ type: 'setEditing', editing: true });
    expect(await invoke('part:file', 'openPopup')).toMatchObject(absent);
    expect(await invoke('part:undo', 'onOpen')).toMatchObject(absent);
    expect(await invoke('part:undo', 'togglePanel')).toMatchObject(absent);
    for (const owner of [42, 'undo', 'inner', 'missing']) {
      expect(await invoke('board', 'openPanel', owner)).toMatchObject(refused);
    }
    expect(api.getUiState().selection.openPanelOwner).toBeNull();
    expect(api.getUiState().panels.some(({ owner }) => owner === 'undo')).toBe(false);

    const open = (partId: string) => api.act({ type: 'openOverlay', overlay: 'swatchPanel', partId });
    for (const partId of ['outer', 'inner', 'outer']) {
      expect(await open(partId)).toMatchObject({
        ok: true, settled: 'ready', state: { selection: { openPanelOwner: partId, partIds: [partId] } }
      });
    }
    expect(await invoke('board', 'openPanel')).toMatchObject({ ok: true, state: { selection: { openPanelOwner: null } } });

    const outer = document.querySelector<HTMLElement>('[data-part="outer"]')!;
    const rect = api.getUiState().parts.find(({ id }) => id === 'outer')!.rect!;
    sendPointer(outer, 'pointerdown', rect.left + 5, rect.top + 5);
    sendPointer(window, 'pointermove', rect.left + 300, rect.top + 300);
    expect(await invoke('board', 'openPanel', 'outer')).toMatchObject(refused);
    expect(api.getUiState().selection.openPanelOwner).toBeNull();
    sendPointer(window, 'pointercancel', rect.left + 300, rect.top + 300);
  });

  it('tracks real user interactions: swatch folder visibility, file menu, catalog, edit mode, selection, and focus', () => {
    storeCustomBoard({
      panels: [
        {
          id: 'main',
          at: { x: 0.05, y: 0.1 },
          parts: [
            { id: 'p-options', kind: 'action:options', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } },
            { id: 'p-file', kind: 'action:file', cell: { column: 1, row: 0 }, span: { columns: 2, rows: 1 } },
            { id: 'p-color', kind: 'color:swatch', cell: { column: 3, row: 0 }, span: { columns: 2, rows: 2 } }
          ]
        },
        {
          id: 'p-color-panel',
          owner: 'p-color',
          at: { x: 0, y: 0 },
          parts: [{ id: 'p-wheel', kind: 'color:wheel', cell: { column: 0, row: 0 }, span: { columns: 4, rows: 4 } }]
        },
        {
          id: 'float-plate',
          floating: true,
          at: { x: 0.5, y: 0.5 },
          parts: [{ id: 'p-undo', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } }]
        }
      ]
    });
    mountStudio();

    const api = debugApi();
    const initial = api.getUiState();
    expect(initial.parts.find((part) => part.id === 'p-wheel')).toMatchObject({
      visible: false,
      rect: null,
      owner: 'p-color'
    });
    expect(initial.parts.find((part) => part.id === 'p-undo')).toMatchObject({
      floating: true,
      visible: true
    });

    const swatchButton = document.querySelector<HTMLButtonElement>('[data-part="p-color"] button')!;
    swatchButton.focus();
    swatchButton.click();
    flush();

    const afterSwatch = api.getUiState();
    expect(afterSwatch.selection.openPanelOwner).toBe('p-color');
    expect(afterSwatch.parts.find((part) => part.id === 'p-wheel')).toMatchObject({ visible: true });
    expect(afterSwatch.parts.find((part) => part.id === 'p-wheel')?.rect).not.toBeNull();
    expect(afterSwatch.focus.activeElement).toMatchObject({ tag: 'button', partId: 'p-color' });

    document.querySelector<HTMLButtonElement>('[data-part="p-file"] button')!.click();
    flush();
    expect(api.getUiState().overlays.map((overlay) => overlay.name)).toContain('fileMenu');

    const editItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes('Edit layout')
    )!;
    editItem.click();
    flush();

    const inEdit = api.getUiState();
    expect(inEdit.editing).toBe(true);
    expect(inEdit.overlays.map((overlay) => overlay.name)).toContain('editBar');

    const partsButton = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Edit layout"] button')].find(
      (el) => el.textContent?.includes('Parts')
    )!;
    partsButton.click();
    flush();

    expect(api.getUiState().overlays).toContainEqual(
      expect.objectContaining({ name: 'catalog', kind: 'modal', props: { target: 'parts', away: false } })
    );
  });
});

describe('hitTest stacking order, modal stack, and DOM elementsFromPoint (Finding 5)', () => {
  it('prefers a floating panel (z-index 2) over a later regular panel at the same coordinates', async () => {
    // Floating panel appears FIRST in board.panels; regular panel appears SECOND at the exact same spot.
    // CSS `.panel[data-floating] { z-index: 2 }` paints the floating panel above the regular panel.
    storeCustomBoard({
      panels: [
        {
          id: 'floating-top',
          floating: true,
          at: { x: 0.15, y: 0.2 },
          parts: [{ id: 'float-undo', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 2 } }]
        },
        {
          id: 'regular-under',
          at: { x: 0.15, y: 0.2 },
          parts: [{ id: 'reg-redo', kind: 'action:redo', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 2 } }]
        }
      ]
    });
    mountStudio();

    const api = debugApi();
    const state = api.getUiState();
    const floatRect = state.parts.find((part) => part.id === 'float-undo')!.rect!;
    const regRect = state.parts.find((part) => part.id === 'reg-redo')!.rect!;
    // Find a coordinate inside BOTH parts.
    const overlapLeft = Math.max(floatRect.left, regRect.left);
    const overlapTop = Math.max(floatRect.top, regRect.top);
    const overlapRight = Math.min(floatRect.left + floatRect.width, regRect.left + regRect.width);
    const overlapBottom = Math.min(floatRect.top + floatRect.height, regRect.top + regRect.height);
    expect(overlapRight).toBeGreaterThan(overlapLeft);
    expect(overlapBottom).toBeGreaterThan(overlapTop);

    const probe = { x: (overlapLeft + overlapRight) / 2, y: (overlapTop + overlapBottom) / 2 };
    expect(api.hitTest(probe)).toMatchObject({
      hit: true,
      target: 'part',
      partId: 'float-undo',
      panelId: 'floating-top'
    });
  });

  it('tracks real modal stack order for hitTest and unnamed closeOverlay in both open orders', async () => {
    mountStudio();
    const api = debugApi();
    const probe = { x: 640, y: 400 };

    // Open Brush Studio first, then Catalog on top -> Catalog must win hitTest and unnamed closeOverlay.
    const openStudio = await api.act({ type: 'openOverlay', overlay: 'brushStudio' });
    expect(openStudio.ok && openStudio.settled).toBe('ready');
    const openCatalog = await api.act({ type: 'openOverlay', overlay: 'catalog', target: 'parts' });
    expect(openCatalog.ok && openCatalog.settled).toBe('ready');

    const overlaysOrder1 = api.getUiState().overlays.filter((o) => o.kind === 'modal').map((o) => o.name);
    expect(overlaysOrder1).toEqual(['brushStudio', 'catalog']);
    expect(api.hitTest(probe)).toMatchObject({ hit: true, target: 'overlay', overlay: { name: 'catalog' } });

    const closeTop1 = await api.act({ type: 'closeOverlay' });
    expect(closeTop1.ok && closeTop1.settled).toBe('ready');
    expect(api.getUiState().overlays.map((o) => o.name)).toContain('brushStudio');
    expect(api.getUiState().overlays.map((o) => o.name)).not.toContain('catalog');
    expect(api.hitTest(probe)).toMatchObject({ hit: true, target: 'overlay', overlay: { name: 'brushStudio' } });

    await api.act({ type: 'closeOverlay' });
    expect(api.getUiState().overlays.filter((o) => o.kind === 'modal')).toEqual([]);

    // Reverse order: open Catalog first, then Brush Studio on top -> Brush Studio must win.
    await api.act({ type: 'openOverlay', overlay: 'catalog', target: 'interface' });
    await api.act({ type: 'openOverlay', overlay: 'brushStudio' });
    const overlaysOrder2 = api.getUiState().overlays.filter((o) => o.kind === 'modal').map((o) => o.name);
    expect(overlaysOrder2).toEqual(['catalog', 'brushStudio']);
    expect(api.hitTest(probe)).toMatchObject({ hit: true, target: 'overlay', overlay: { name: 'brushStudio' } });

    await api.act({ type: 'closeOverlay' });
    expect(api.getUiState().overlays.map((o) => o.name)).toContain('catalog');
    expect(api.getUiState().overlays.map((o) => o.name)).not.toContain('brushStudio');
  });

  it('updates an open modal in place: openPen measures in the open studio, a new open starts on the Pen page', async () => {
    mountStudio();
    const api = debugApi();
    const modals = () =>
      api
        .getUiState()
        .overlays.filter((o) => o.kind === 'modal')
        .map((o) => (o.name === 'catalog' ? ['catalog', o.props.target] : o.name === 'brushStudio' ? ['brushStudio', o.props.startOnPen, o.props.measuring] : [o.name]));

    await api.act({ type: 'openOverlay', overlay: 'brushStudio' });
    await api.act({ type: 'openOverlay', overlay: 'catalog', target: 'parts' });
    expect(modals()).toEqual([['brushStudio', false, false], ['catalog', 'parts']]);

    // A measurement request reaches the open studio, which stays on its page and in its place.
    await api.act({ type: 'openOverlay', overlay: 'brushStudio', measure: true });
    await api.act({ type: 'openOverlay', overlay: 'catalog', target: 'interface' });
    expect(modals()).toEqual([['brushStudio', false, true], ['catalog', 'interface']]);

    // Closing the studio drops its measurement; opening it anew from the pressure parts starts on the Pen page.
    await api.act({ type: 'closeOverlay', overlay: 'brushStudio' });
    await api.act({ type: 'openOverlay', overlay: 'brushStudio', startOnPen: true });
    expect(modals()).toEqual([['catalog', 'interface'], ['brushStudio', true, false]]);
  });

  it('measures the spawn menu from its ring buttons and the active card', async () => {
    mountStudio();
    const api = debugApi();
    await api.act({ type: 'setEditing', editing: true });
    await api.act({ type: 'openOverlay', overlay: 'spawnMenu', at: { x: 400, y: 300 } });
    const root = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Add part"]')!;
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1280, 800));
    const [first, second] = root.querySelectorAll<HTMLButtonElement>('button[aria-pressed]');
    vi.spyOn(first!, 'getBoundingClientRect').mockReturnValue(new DOMRect(300, 230, 40, 20));
    vi.spyOn(second!, 'getBoundingClientRect').mockReturnValue(new DOMRect(460, 320, 40, 20));
    const menu = () => api.getUiState().overlays.find(({ name }) => name === 'spawnMenu');
    expect(menu()?.rect).toEqual({ left: 300, top: 230, width: 200, height: 110 });

    first!.click();
    flush();
    vi.spyOn(root.children[1]!, 'getBoundingClientRect').mockReturnValue(new DOMRect(530, 200, 120, 170));
    expect(menu()?.rect).toEqual({ left: 300, top: 200, width: 350, height: 170 });
    expect(api.hitTest({ x: 535, y: 210 })).toMatchObject({ target: 'overlay', local: { x: 235, y: 10 } });
  });

  it('uses document.elementsFromPoint order when the DOM is laid out in a browser', () => {
    storeCustomBoard({
      panels: [
        {
          id: 'p-a',
          at: { x: 0.1, y: 0.1 },
          parts: [{ id: 'part-a', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 2 } }]
        },
        {
          id: 'p-b',
          at: { x: 0.1, y: 0.1 },
          parts: [{ id: 'part-b', kind: 'action:redo', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 2 } }]
        }
      ]
    });
    mountStudio();
    const api = debugApi();

    const boardEl = document.querySelector<HTMLElement>('[data-part="part-a"]')!.closest<HTMLElement>('[data-panel]')!
      .parentElement!;
    const partA = document.querySelector<HTMLElement>('[data-part="part-a"]')!;
    const partB = document.querySelector<HTMLElement>('[data-part="part-b"]')!;

    vi.spyOn(boardEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1280, 800));
    vi.spyOn(partA, 'getBoundingClientRect').mockReturnValue(new DOMRect(128, 80, 68, 68));
    vi.spyOn(partB, 'getBoundingClientRect').mockReturnValue(new DOMRect(128, 80, 68, 68));

    // Simulate the browser placing `part-a` in front of `part-b` in elementsFromPoint.
    const elementsFromPoint = vi.fn().mockReturnValue([partA, partB, boardEl]);
    Object.defineProperty(document, 'elementsFromPoint', { value: elementsFromPoint, configurable: true });
    try {
      const hit = api.hitTest({ x: 150, y: 100 });
      expect(elementsFromPoint).toHaveBeenCalledWith(150, 100);
      expect(hit).toMatchObject({
        hit: true,
        target: 'part',
        partId: 'part-a',
        panelId: 'p-a',
        local: { x: 22, y: 20 }
      });
    } finally {
      delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
    }
  });
});

describe('Regression tests for findings 1–6 (user-reachability invariants)', () => {
  it('Finding 1: movePart and spawnPart enforce edit/visibility/drop rules and refuse closed swatch folders or unreachable cells', async () => {
    storeCustomBoard({
      panels: [
        {
          id: 'main',
          at: { x: 0.05, y: 0.1 },
          parts: [
            { id: 'p-undo', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } },
            { id: 'p-redo', kind: 'action:redo', cell: { column: 1, row: 0 }, span: { columns: 1, rows: 1 } },
            { id: 'p-swatch', kind: 'color:swatch', cell: { column: 2, row: 0 }, span: { columns: 1, rows: 1 } }
          ]
        },
        {
          id: 'swatch-folder',
          owner: 'p-swatch',
          at: { x: 0, y: 0 },
          parts: [{ id: 'p-wheel', kind: 'color:wheel', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 2 } }]
        }
      ]
    });
    mountStudio();
    const api = debugApi();

    // Moving outside edit mode is refused.
    const liveMove = await api.act({ type: 'movePart', partId: 'p-undo', cell: { column: 1, row: 0 } });
    expect(liveMove.ok).toBe(false);
    if (!liveMove.ok) {
      expect(liveMove.error.code).toBe('precondition_failed');
    }

    // Spawning into a closed swatch folder is refused.
    const spawnClosed = await api.act({
      type: 'spawnPart',
      kind: 'action:fill',
      panelId: 'swatch-folder',
      cell: { column: 0, row: 2 }
    });
    expect(spawnClosed.ok).toBe(false);
    if (!spawnClosed.ok) {
      expect(spawnClosed.error.code).toBe('precondition_failed');
    }

    await api.act({ type: 'setEditing', editing: true });

    // Moving into a closed swatch folder is refused and leaves board untouched.
    const moveClosed = await api.act({
      type: 'movePart',
      partId: 'p-undo',
      panelId: 'swatch-folder',
      cell: { column: 0, row: 2 }
    });
    expect(moveClosed.ok).toBe(false);
    if (!moveClosed.ok) {
      expect(moveClosed.error.code).toBe('precondition_failed');
    }

    expect(api.getUiState().parts.find((part) => part.id === 'p-undo')?.panelId).toBe('main');

    // Moving to a cell far outside the panel's drop halo is refused and creates no stray panel.
    const panelCountBefore = api.getUiState().panels.length;
    const moveUnreachable = await api.act({
      type: 'movePart',
      partId: 'p-undo',
      panelId: 'main',
      cell: { column: 20, row: 20 }
    });
    expect(moveUnreachable.ok).toBe(false);
    if (!moveUnreachable.ok) {
      expect(moveUnreachable.error.code).toBe('precondition_failed');
    }

    expect(api.getUiState().panels.length).toBe(panelCountBefore);
    expect(api.getUiState().parts.find((part) => part.id === 'p-undo')?.cell).toEqual({
      column: 0,
      row: 0,
      columns: 1,
      rows: 1
    });

    // Opening the swatch folder makes it reachable for other parts, while still refusing self-ancestry drop.
    await api.act({ type: 'openOverlay', overlay: 'swatchPanel', partId: 'p-swatch' });
    const selfDrop = await api.act({
      type: 'movePart',
      partId: 'p-swatch',
      panelId: 'swatch-folder',
      cell: { column: 0, row: 2 }
    });
    expect(selfDrop.ok).toBe(false);
    if (!selfDrop.ok) {
      expect(selfDrop.error.code).toBe('precondition_failed');
    }

    const moveIntoOpen = await api.act({
      type: 'movePart',
      partId: 'p-undo',
      panelId: 'swatch-folder',
      cell: { column: 0, row: 2 }
    });
    expect(moveIntoOpen.ok).toBe(true);
    if (moveIntoOpen.ok) {
      expect(moveIntoOpen.state.parts.find((part) => part.id === 'p-undo')?.panelId).toBe('swatch-folder');
    }
  });

  it('Finding 2 & 3: rejects board-mutating actions with `busy` while a drag owns the board, and enforces resize handle eligibility', async () => {
    storeCustomBoard({
      panels: [
        {
          id: 'tools',
          at: { x: 0.1, y: 0.1 },
          parts: [
            { id: 'p-undo', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } },
            { id: 'p-redo', kind: 'action:redo', cell: { column: 1, row: 0 }, span: { columns: 1, rows: 1 } },
            { id: 'p-size', kind: 'value:size', cell: { column: 2, row: 0 }, span: { columns: 1, rows: 1 } }
          ]
        }
      ]
    });
    mountStudio();
    const api = debugApi();

    // Finding 3a: resizePart in live mode (no resize handle) must fail without modifying span.
    const liveResize = await api.act({ type: 'resizePart', partId: 'p-size', span: { columns: 4, rows: 1 } });
    expect(liveResize.ok).toBe(false);
    if (!liveResize.ok) {
      expect(liveResize.error.code).toBe('precondition_failed');
    }

    expect(api.getUiState().parts.find((part) => part.id === 'p-size')?.cell.columns).toBe(1);

    // Enter edit mode: resizePart on an UNSELECTED part must still fail.
    await api.act({ type: 'setEditing', editing: true });
    const unselectedResize = await api.act({ type: 'resizePart', partId: 'p-size', span: { columns: 4, rows: 1 } });
    expect(unselectedResize.ok).toBe(false);
    if (!unselectedResize.ok) {
      expect(unselectedResize.error.code).toBe('precondition_failed');
    }

    // Multi-select: no resize handle exists -> resizePart must fail.
    await api.act({ type: 'selectPart', partId: null, partIds: ['p-undo', 'p-size'] });
    const multiResize = await api.act({ type: 'resizePart', partId: 'p-size', span: { columns: 4, rows: 1 } });
    expect(multiResize.ok).toBe(false);
    if (!multiResize.ok) {
      expect(multiResize.error.code).toBe('precondition_failed');
    }

    await api.act({ type: 'selectPart', partId: 'p-size' });

    // Finding 2 & 3b: start a real pointer drag on `p-undo` (pointer 1) and keep it carried.
    const undoRect = api.getUiState().parts.find((part) => part.id === 'p-undo')!.rect!;
    const undoEl = document.querySelector<HTMLElement>('[data-part="p-undo"]')!;
    sendPointer(undoEl, 'pointerdown', undoRect.left + 10, undoRect.top + 10, 1);
    sendPointer(window, 'pointermove', undoRect.left + 300, undoRect.top + 300, 1);

    // Every board-mutating / selection / resize action must return `busy` while pointer 1 owns the board.
    const busyActions: LegoUiAction[] = [
      { type: 'removePart', partId: 'p-redo' },
      { type: 'movePart', partId: 'p-redo', cell: { column: 0, row: 1 } },
      { type: 'resizePart', partId: 'p-size', span: { columns: 3, rows: 1 } },
      { type: 'selectPart', partId: 'p-redo' },
      { type: 'spawnPart', kind: 'action:fill' }
    ];
    for (const action of busyActions) {
      const result = await api.act(action);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('busy');
      }
    }

    // Releasing the real drag commits `p-undo` cleanly; `p-redo` is still intact.
    sendPointer(window, 'pointerup', undoRect.left + 300, undoRect.top + 300, 1);
    expect(api.getUiState().parts.some((part) => part.id === 'p-redo')).toBe(true);
    expect(api.getUiState().parts.find((part) => part.id === 'p-size')?.cell.columns).toBe(1);
  });

  it('does not exempt the control of an earlier popup from dismissing one the debug host opened', async () => {
    storeCustomBoard({
      panels: [
        {
          id: 'main',
          at: { x: 0.05, y: 0.1 },
          parts: [{ id: 'p-file', kind: 'action:file', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 1 } }]
        }
      ]
    });
    mountStudio();
    const api = debugApi();
    const file = document.querySelector<HTMLButtonElement>('[data-part="p-file"] button')!;
    file.click();
    flush();
    expect(document.querySelector('[role="menu"][aria-label="File"]')).not.toBeNull();
    await api.act({ type: 'closeOverlay', overlay: 'fileMenu' });
    expect(document.querySelector('[role="menu"][aria-label="File"]')).toBeNull();

    await api.act({ type: 'openOverlay', overlay: 'fileMenu' });
    expect(document.querySelector('[role="menu"][aria-label="File"]')).not.toBeNull();
    sendPointer(file, 'pointerdown', 0, 0);
    expect(document.querySelector('[role="menu"][aria-label="File"]')).toBeNull();
  });

  it('Finding 4: refuses fabricated swatchPanel, missing fileMenu, live-mode looks popup, and hidden multi-select', async () => {
    // Custom board with NO File tile, a regular `p-undo`, a look-capable `p-size`, and a closed swatch folder.
    storeCustomBoard({
      panels: [
        {
          id: 'main',
          at: { x: 0.05, y: 0.1 },
          parts: [
            { id: 'p-undo', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } },
            { id: 'p-size', kind: 'value:size', cell: { column: 1, row: 0 }, span: { columns: 1, rows: 1 } },
            { id: 'p-swatch', kind: 'color:swatch', cell: { column: 2, row: 0 }, span: { columns: 1, rows: 1 } }
          ]
        },
        {
          id: 'p-swatch-panel',
          owner: 'p-swatch',
          at: { x: 0, y: 0 },
          parts: [{ id: 'p-wheel', kind: 'color:wheel', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 2 } }]
        }
      ]
    });
    mountStudio();
    const api = debugApi();

    // `fileMenu` must refuse when no File tile exists on the board.
    const missingFile = await api.act({ type: 'openOverlay', overlay: 'fileMenu' });
    expect(missingFile.ok).toBe(false);
    if (!missingFile.ok) {
      expect(missingFile.error.code).toBe('precondition_failed');
    }

    expect(document.querySelector('[role="menu"][aria-label="File"]')).toBeNull();

    // Look chooser popup must refuse in live mode.
    const liveLooks = await api.act({ type: 'openOverlay', overlay: 'popup', partId: 'p-size' });
    expect(liveLooks.ok).toBe(false);
    if (!liveLooks.ok) {
      expect(liveLooks.error.code).toBe('precondition_failed');
    }

    // Enter edit mode.
    await api.act({ type: 'setEditing', editing: true });

    // Opening `swatchPanel` for non-swatch `p-undo` must fail and never fabricate an empty `p-undo-panel`.
    const bogusSwatch = await api.act({ type: 'openOverlay', overlay: 'swatchPanel', partId: 'p-undo' });
    expect(bogusSwatch.ok).toBe(false);
    if (!bogusSwatch.ok) {
      expect(bogusSwatch.error.code).toBe('precondition_failed');
    }

    expect(api.getUiState().panels.some((panel) => panel.id === 'p-undo-panel')).toBe(false);
    expect(api.getUiState().selection.openPanelOwner).toBeNull();

    // Multi-select must refuse hidden parts inside closed swatch folders (`p-wheel`).
    const hiddenMulti = await api.act({ type: 'selectPart', partId: null, partIds: ['p-undo', 'p-wheel'] });
    expect(hiddenMulti.ok).toBe(false);
    if (!hiddenMulti.ok) {
      expect(hiddenMulti.error.code).toBe('precondition_failed');
    }

    expect(api.getUiState().selection.partIds).toEqual([]);

    // Look chooser succeeds once `p-size` is selected in edit mode.
    await api.act({ type: 'selectPart', partId: 'p-size' });
    const validLooks = await api.act({ type: 'openOverlay', overlay: 'popup', partId: 'p-size' });
    expect(validLooks.ok).toBe(true);
    expect(document.querySelector('[data-part-kind="Looks"]')).not.toBeNull();
  });

  it('Finding 6: malformed payload shapes resolve cleanly with `invalid_action` instead of rejecting', async () => {
    mountStudio();
    const api = debugApi();

    const malformed: unknown[] = [
      null,
      undefined,
      'setEditing',
      {},
      { type: 'setEditing', editing: 'true' },
      { type: 'openOverlay', overlay: null },
      { type: 'openOverlay', overlay: 'spawnMenu', at: null },
      { type: 'openOverlay', overlay: 'spawnMenu', at: { x: '10', y: 20 } },
      { type: 'closeOverlay', overlay: 123 },
      { type: 'invoke', nodeId: 42, op: 'close' },
      { type: 'invoke', nodeId: 'board', op: 'openCatalog', args: 'parts' },
      { type: 'selectPart', partId: null, partIds: 1 },
      { type: 'selectPart', partId: null, partIds: ['ps-undo', 42] },
      { type: 'selectPart', partId: 99 },
      { type: 'movePart', partId: 'ps-undo', cell: null },
      { type: 'movePart', partId: 'ps-undo', cell: { column: 0, row: 0 }, span: null },
      { type: 'movePart', partId: 'ps-undo', cell: { column: 1.5, row: 0 } },
      { type: 'movePart', partId: 123, cell: { column: 0, row: 0 } },
      { type: 'resizePart', partId: 'ps-undo', span: null },
      { type: 'resizePart', partId: 'ps-undo', span: { columns: 0, rows: 1 } },
      { type: 'spawnPart', kind: 'action:undo', span: null },
      { type: 'spawnPart', kind: 'action:undo', cell: null },
      { type: 'spawnPart', kind: null },
      { type: 'removePart', partId: null },
      { type: 'switchWorkspace', workspaceId: null }
    ];

    for (const action of malformed) {
      const result = await api.act(action as LegoUiAction);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('invalid_action');
        expect(result.state).toBeDefined();
      }
    }

    // Also verify non-object / malformed hitTest input never throws.
    expect(api.hitTest(null as unknown as { x: number; y: number })).toMatchObject({ hit: false, target: 'none' });
  });
});

describe('Full user-gesture equivalence for move, resize, spawn, and overlays (Finding 9)', () => {
  it('matches real pointer gestures for move (with dwell), resize, spawn onto panel, and overlays on identical fixtures', async () => {
    const fixture: Board = {
      panels: [
        {
          id: 'p1',
          at: { x: 0.05, y: 0.1 },
          parts: [
            { id: 'u-options', kind: 'action:options', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } },
            { id: 'u-undo', kind: 'action:undo', cell: { column: 1, row: 0 }, span: { columns: 1, rows: 1 } },
            { id: 'u-size', kind: 'value:size', cell: { column: 2, row: 0 }, span: { columns: 1, rows: 1 } }
          ]
        },
        {
          id: 'p2',
          at: { x: 0.4, y: 0.1 },
          parts: [
            { id: 'u-redo', kind: 'action:redo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } },
            { id: 'u-fill', kind: 'action:fill', cell: { column: 1, row: 0 }, span: { columns: 1, rows: 1 } }
          ]
        }
      ]
    };

    // --- Run 1: Real user pointer gestures (with real dwell timers) ---
    vi.useFakeTimers();
    storeCustomBoard(fixture);
    const userMount = mountStudio();
    const userApi = debugApi();

    // Enter edit mode via Options -> Edit layout.
    document.querySelector<HTMLButtonElement>('[data-part="u-options"] button')!.click();
    flush();
    [...document.querySelectorAll<HTMLButtonElement>('dialog[aria-label="Parts and Options"] button')]
      .find((el) => el.textContent?.trim() === 'Edit layout')!
      .click();
    flush();

    // 1. Move `u-undo` from `p1` (1,0) onto `p2` (0,0) via pointerdown + pointermove + join dwell + pointerup.
    const undoRect = userApi.getUiState().parts.find((part) => part.id === 'u-undo')!.rect!;
    const p2Origin = userApi.getUiState().panels.find((panel) => panel.id === 'p2')!.origin!;
    const undoEl = document.querySelector<HTMLElement>('[data-part="u-undo"]')!;
    vi.spyOn(undoEl, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(undoRect.left, undoRect.top, undoRect.width, undoRect.height)
    );
    const grabX = 16;
    const grabY = 16;
    sendPointer(undoEl, 'pointerdown', undoRect.left + grabX, undoRect.top + grabY, 1);
    sendPointer(window, 'pointermove', p2Origin.x + grabX, p2Origin.y + grabY, 1);
    vi.advanceTimersByTime(joinDelay + reorderDelay + 50);
    flush();
    sendPointer(window, 'pointerup', p2Origin.x + grabX, p2Origin.y + grabY, 1);
    const userAfterMove = normalizeBoardGeometry(userApi.getUiState());

    // 2. Select `u-size` via tap and resize it from 1x1 to 4x1 via its corner resize handle.
    const sizeRect = userApi.getUiState().parts.find((part) => part.id === 'u-size')!.rect!;
    const sizeEl = document.querySelector<HTMLElement>('[data-part="u-size"]')!;
    sendPointer(sizeEl, 'pointerdown', sizeRect.left + 10, sizeRect.top + 10, 1);
    sendPointer(window, 'pointerup', sizeRect.left + 10, sizeRect.top + 10, 1);
    const resizeHandle = document.querySelector<HTMLElement>('[aria-label="Resize"]')!;
    const pitch = userApi.getUiState().board.pitch;
    sendPointer(resizeHandle, 'pointerdown', 100, 100, 1);
    sendPointer(window, 'pointermove', 100 + 3 * pitch, 100, 1);
    sendPointer(window, 'pointerup', 100 + 3 * pitch, 100, 1);
    const userAfterResize = normalizeBoardGeometry(userApi.getUiState());

    // 3. Open Parts catalog and drag an `Eraser` (`action:eraser`) tile onto `p2` cell (2, 0).
    const partsButton = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Edit layout"] button')].find(
      (el) => el.textContent?.includes('Parts')
    )!;
    partsButton.click();
    flush();
    const eraserTile = document.querySelector<HTMLElement>('dialog[aria-label="Parts and Options"] [title="Eraser"]')!;
    // Eraser has default span 3×1 (104×32 px); hold at (16, 16) from its top-left and drop at cell (2, 0).
    vi.spyOn(eraserTile, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 3 * pitch - 4, 32));
    const p2OriginAfterResize = userApi.getUiState().panels.find((panel) => panel.id === 'p2')!.origin!;
    sendPointer(eraserTile, 'pointerdown', 10 + grabX, 10 + grabY, 1);
    sendPointer(window, 'pointermove', p2OriginAfterResize.x + 2 * pitch + grabX, p2OriginAfterResize.y + grabY, 1);
    vi.advanceTimersByTime(joinDelay + reorderDelay + 50);
    flush();
    sendPointer(window, 'pointerup', p2OriginAfterResize.x + 2 * pitch + grabX, p2OriginAfterResize.y + grabY, 1);
    const userAfterSpawn = normalizeBoardGeometry(userApi.getUiState());

    userMount.dispose();
    vi.useRealTimers();
    localStorage.clear();

    // --- Run 2: Equivalent `act()` calls on the exact same fixture ---
    storeCustomBoard(fixture);
    mountStudio();
    const actApi = debugApi();

    await actApi.act({ type: 'setEditing', editing: true });

    const actMove = await actApi.act({
      type: 'movePart',
      partId: 'u-undo',
      panelId: 'p2',
      cell: { column: 0, row: 0 }
    });
    expect(actMove.ok).toBe(true);
    if (actMove.ok) {
      expect(actMove.settled).toBe('layout');
      expect(normalizeBoardGeometry(actMove.state)).toEqual(userAfterMove);
    }

    await actApi.act({ type: 'selectPart', partId: 'u-size' });
    const actResize = await actApi.act({ type: 'resizePart', partId: 'u-size', span: { columns: 4, rows: 1 } });
    expect(actResize.ok).toBe(true);
    if (actResize.ok) {
      expect(normalizeBoardGeometry(actResize.state)).toEqual(userAfterResize);
    }

    await actApi.act({ type: 'openOverlay', overlay: 'catalog', target: 'parts' });
    const actSpawn = await actApi.act({
      type: 'spawnPart',
      kind: 'action:eraser',
      panelId: 'p2',
      cell: { column: 2, row: 0 }
    });
    expect(actSpawn.ok).toBe(true);
    if (actSpawn.ok) {
      expect(actSpawn.state.overlays.some((overlay) => overlay.name === 'catalog')).toBe(false);
      expect(normalizeBoardGeometry(actSpawn.state)).toEqual(userAfterSpawn);
    }
  });

  it('opens and closes every valid overlay with `settled: "ready"` and routes workspace switches cleanly', async () => {
    storeCustomBoard({
      panels: [
        {
          id: 'main',
          at: { x: 0.05, y: 0.05 },
          parts: [
            { id: 'p-options', kind: 'action:options', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } },
            { id: 'p-file', kind: 'action:file', cell: { column: 1, row: 0 }, span: { columns: 2, rows: 1 } },
            { id: 'p-size', kind: 'value:size', cell: { column: 3, row: 0 }, span: { columns: 1, rows: 1 } }
          ]
        }
      ]
    });
    mountStudio();
    const api = debugApi();

    const fileMenu = await api.act({ type: 'openOverlay', overlay: 'fileMenu' });
    expect(fileMenu.ok && fileMenu.settled).toBe('ready');
    expect(document.querySelector('[role="menu"][aria-label="File"]')).not.toBeNull();
    const closedFile = await api.act({ type: 'closeOverlay', overlay: 'fileMenu' });
    expect(closedFile.ok && closedFile.settled).toBe('ready');
    expect(document.querySelector('[role="menu"][aria-label="File"]')).toBeNull();

    const editOn = await api.act({ type: 'setEditing', editing: true });
    expect(editOn.ok && editOn.settled).toBe('ready');
    const spawnOpen = await api.act({ type: 'openOverlay', overlay: 'spawnMenu', at: { x: 400, y: 300 } });
    expect(spawnOpen.ok && spawnOpen.settled).toBe('ready');
    expect(api.hitTest({ x: 400, y: 300 })).toMatchObject({
      hit: true,
      target: 'overlay',
      overlay: { name: 'spawnMenu' }
    });
    await api.act({ type: 'closeOverlay', overlay: 'spawnMenu' });

    const floating = await api.act({ type: 'spawnPart', kind: 'floating' });
    expect(floating.ok && floating.createdPanelId).toBeTruthy();

    const swatch = await api.act({ type: 'spawnPart', kind: 'color:swatch' });
    expect(swatch.ok && swatch.createdPartId).toBeTruthy();
    if (swatch.ok) {
      const removed = await api.act({ type: 'removePart', partId: swatch.createdPartId! });
      expect(removed.ok).toBe(true);
      if (removed.ok) {
        expect(removed.state.parts.find((part) => part.id === swatch.createdPartId)).toBeUndefined();
        expect(removed.state.panels.find((panel) => panel.owner === swatch.createdPartId)).toBeUndefined();
      }
    }

    const switched = await api.act({ type: 'switchWorkspace', workspaceId: 'procreate' });
    expect(switched.ok).toBe(true);
    if (switched.ok) {
      expect(switched.state.workspace.id).toBe('procreate');
      expect(switched.state.parts.some((part) => part.id === 'pc-layers')).toBe(true);
    }
  });
});

describe('untracked reads and STRICT_READ_UNTRACKED safety', () => {
  it('emits zero STRICT_READ_UNTRACKED warnings and creates no reactive subscriptions when called inside tracking or strict scopes', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    mountStudio();
    const api = debugApi();

    const strictSnapshot = untrack(() => {
      const state = api.getUiState();
      api.hitTest({ x: 100, y: 100 });
      return state;
    }, '<StrictDebugCaller>');
    expect(strictSnapshot.parts.length).toBeGreaterThan(0);

    let runs = 0;
    const stopEffect = createRoot((disposeRoot) => {
      createEffect(
        () => {
          runs += 1;
          api.getUiState();
          api.hitTest({ x: 50, y: 50 });
        },
        () => {}
      );
      return disposeRoot;
    });
    flush();
    expect(runs).toBe(1);

    await api.act({ type: 'setEditing', editing: true });
    await api.act({ type: 'openOverlay', overlay: 'catalog', target: 'parts' });
    await api.act({ type: 'switchWorkspace', workspaceId: 'procreate' });
    flush();
    expect(runs).toBe(1);
    stopEffect();

    const warnings = [...warnSpy.mock.calls, ...errorSpy.mock.calls]
      .flat()
      .map(String)
      .filter((text) => text.includes('STRICT_READ_UNTRACKED'));
    expect(warnings).toEqual([]);
  });
});

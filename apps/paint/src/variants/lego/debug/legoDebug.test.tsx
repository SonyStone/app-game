// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { ok } from 'neverthrow';
import { createEffect, createRoot, flush, untrack } from 'solid-js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaintDebugHost } from '../../../features/debug/paintDebug';
import type { EngineCommand, EngineHandlers } from '../../../features/engine/openPaintTransport';
import { settingsKeys, settingsStorageName } from '../../../shared/settings/settingsStore';
import type { Board } from '../board';
import { LegoStudio } from '../LegoStudio';
import type { LegoDebugApi, LegoUiAction } from './legoDebug';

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

let dispose: (() => void) | undefined;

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
  unmountStudio();
  delete globalThis.__paintLegoDebug;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function unmountStudio() {
  dispose?.();
  dispose = undefined;
  flush();
}

function mountStudio(withDebugHost = true) {
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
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
  return host;
}

function storeCustomBoard(board: Board) {
  localStorage.setItem(boardStorageName, JSON.stringify({ version: 5, board }));
  localStorage.setItem(choiceStorageName, JSON.stringify({ version: 1, active: 'custom' }));
}

function debugApi(): LegoDebugApi {
  expect(globalThis.__paintLegoDebug).toBeDefined();
  return globalThis.__paintLegoDebug!;
}

describe('LEGO debug surface installation and disposal', () => {
  it('installs on globalThis.__paintLegoDebug only inside PaintDebugHost and cleans up on disposal', async () => {
    mountStudio(false);
    expect(globalThis.__paintLegoDebug).toBeUndefined();
    unmountStudio();

    mountStudio(true);
    const api = debugApi();
    expect(typeof api.getUiState).toBe('function');
    expect(typeof api.hitTest).toBe('function');
    expect(typeof api.act).toBe('function');

    unmountStudio();
    expect(globalThis.__paintLegoDebug).toBeUndefined();

    const afterDispose = await api.act({ type: 'setEditing', editing: true });
    expect(afterDispose.ok).toBe(false);
    if (!afterDispose.ok) {
      expect(afterDispose.error.code).toBe('disposed');
    }
  });
});

describe('getUiState snapshot after real interactions', () => {
  it('returns a JSON-serializable snapshot with grid geometry, placed parts, workspace, theme, and execution mode', () => {
    mountStudio();
    const state = debugApi().getUiState();

    // Verify strict JSON serializability (no Maps, Sets, Symbols, DOM refs, or NaN).
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);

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
    expect(sizePart?.rect).not.toBeNull();
    // `ps-size` fuses on its right side with `ps-opacity` (+2 px CSS fusion padding).
    expect(sizePart?.rect?.width).toBe(3 * 36 - 4 + 2);
    expect(sizePart?.rect?.height).toBe(32);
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

    // Click the color swatch to open its owned panel.
    const swatchButton = document.querySelector<HTMLButtonElement>('[data-part="p-color"] button')!;
    swatchButton.focus();
    swatchButton.click();
    flush();

    const afterSwatch = api.getUiState();
    expect(afterSwatch.selection.openPanelOwner).toBe('p-color');
    expect(afterSwatch.parts.find((part) => part.id === 'p-wheel')).toMatchObject({
      visible: true
    });
    expect(afterSwatch.parts.find((part) => part.id === 'p-wheel')?.rect).not.toBeNull();
    expect(afterSwatch.focus.activeElement).toMatchObject({
      tag: 'button',
      partId: 'p-color'
    });

    // Click File part to open FileMenu popup.
    document.querySelector<HTMLButtonElement>('[data-part="p-file"] button')!.click();
    flush();
    expect(api.getUiState().overlays.map((overlay) => overlay.name)).toContain('fileMenu');

    // Click Edit layout inside the File menu.
    const editItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes('Edit layout')
    )!;
    editItem.click();
    flush();

    const inEdit = api.getUiState();
    expect(inEdit.editing).toBe(true);
    expect(inEdit.overlays.map((overlay) => overlay.name)).toContain('editBar');

    // Click Parts on the Edit bar to open the catalog modal.
    const partsButton = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Edit layout"] button')].find(
      (el) => el.textContent?.includes('Parts')
    )!;
    partsButton.click();
    flush();

    const withCatalog = api.getUiState();
    expect(withCatalog.overlays).toContainEqual(
      expect.objectContaining({ name: 'catalog', kind: 'modal', props: { target: 'parts', away: false } })
    );
  });
});

describe('hitTest on overlapping parts and overlays', () => {
  it('returns topmost overlapping part in paint order and prefers open overlays over parts underneath', async () => {
    // Panel B sits on top of Panel A at the exact same coordinates; owned folder sits above both when open.
    storeCustomBoard({
      panels: [
        {
          id: 'bottom-panel',
          at: { x: 0.1, y: 0.1 },
          parts: [{ id: 'bottom-part', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 2 } }]
        },
        {
          id: 'top-panel',
          at: { x: 0.1, y: 0.1 },
          parts: [{ id: 'top-part', kind: 'color:swatch', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 2 } }]
        },
        {
          id: 'top-part-panel',
          owner: 'top-part',
          offset: { column: 0, row: 0 },
          at: { x: 0, y: 0 },
          parts: [{ id: 'owned-part', kind: 'action:redo', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 2 } }]
        }
      ]
    });
    mountStudio();

    const api = debugApi();
    const state = api.getUiState();
    const topRect = state.parts.find((part) => part.id === 'top-part')!.rect!;
    const probe = { x: topRect.left + 12, y: topRect.top + 14 };

    // Top panel wins over bottom panel at identical coordinates, with exact local coords.
    const hitTop = api.hitTest(probe);
    expect(hitTop).toMatchObject({
      hit: true,
      target: 'part',
      partId: 'top-part',
      panelId: 'top-panel',
      kind: 'color:swatch',
      local: { x: 12, y: 14 },
      cell: { column: 0, row: 0 }
    });

    // Opening the swatch's owned panel places `owned-part` directly over `top-part` at offset (0, 0).
    await api.act({ type: 'openOverlay', overlay: 'swatchPanel', partId: 'top-part' });
    const hitOwned = api.hitTest(probe);
    expect(hitOwned).toMatchObject({
      hit: true,
      target: 'part',
      partId: 'owned-part',
      panelId: 'top-part-panel'
    });

    // Opening the full-viewport catalog modal covers the parts beneath it.
    await api.act({ type: 'openOverlay', overlay: 'catalog', target: 'parts' });
    const hitCatalog = api.hitTest(probe);
    expect(hitCatalog).toMatchObject({
      hit: true,
      target: 'overlay',
      overlay: { name: 'catalog', kind: 'modal' },
      local: { x: probe.x, y: probe.y }
    });

    // Closing the catalog and swatch folder reveals `top-part` again.
    await api.act({ type: 'closeOverlay', overlay: 'catalog' });
    await api.act({ type: 'closeOverlay', overlay: 'swatchPanel' });
    expect(api.hitTest(probe)).toMatchObject({ hit: true, target: 'part', partId: 'top-part' });

    // Non-modal overlay (`editBar` positioned directly over `top-part`) also beats parts underneath.
    await api.act({ type: 'setEditing', editing: true });
    const editBarOverlay = api.getUiState().overlays.find((overlay) => overlay.name === 'editBar');
    expect(editBarOverlay?.rect).not.toBeNull();
    const editBarCenter = {
      x: editBarOverlay!.rect!.left + editBarOverlay!.rect!.width / 2,
      y: editBarOverlay!.rect!.top + editBarOverlay!.rect!.height / 2
    };
    expect(api.hitTest(editBarCenter)).toMatchObject({
      hit: true,
      target: 'overlay',
      overlay: { name: 'editBar', kind: 'bar' }
    });
    await api.act({ type: 'setEditing', editing: false });

    // Panel rim padding outside the part rect hits the panel itself.
    const panelRect = api.getUiState().panels.find((panel) => panel.id === 'top-panel')!.rect!;
    const hitRim = api.hitTest({ x: panelRect.left + 2, y: panelRect.top + 2 });
    expect(hitRim).toMatchObject({ hit: true, target: 'panel', panelId: 'top-panel' });

    // Empty viewport hits `board`; out-of-bounds and NaN miss.
    expect(api.hitTest({ x: 1200, y: 750 })).toMatchObject({ hit: true, target: 'board' });
    expect(api.hitTest({ x: 5000, y: 5000 })).toMatchObject({ hit: false, target: 'none', local: null });
    expect(api.hitTest({ x: NaN, y: 10 })).toMatchObject({ hit: false, target: 'none', local: null });
  });
});

describe('act() parity with user paths and typed error handling', () => {
  it('opens and closes every overlay through the same host/operator paths as user clicks', async () => {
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

    // Catalog (interface) matches clicking Options part.
    const cat = await api.act({ type: 'openOverlay', overlay: 'catalog', target: 'interface' });
    expect(cat.ok).toBe(true);
    expect(document.querySelector('dialog[aria-label="Parts and Options"]')).not.toBeNull();
    expect(document.querySelector('section[aria-label="Interface"]')).not.toBeNull();
    if (cat.ok) {
      expect(cat.state.overlays).toContainEqual(
        expect.objectContaining({ name: 'catalog', props: { target: 'interface', away: false } })
      );
    }

    // Unnamed closeOverlay closes the topmost overlay (catalog).
    const closedCat = await api.act({ type: 'closeOverlay' });
    expect(closedCat.ok).toBe(true);
    expect(document.querySelector('dialog[aria-label="Parts and Options"]')).toBeNull();

    // Brush studio (Pen page + measuring) routes through `studio.openPen`.
    const studio = await api.act({ type: 'openOverlay', overlay: 'brushStudio', startOnPen: true, measure: true });
    expect(studio.ok).toBe(true);
    expect(document.querySelector('dialog[aria-label="Brush studio"]')).not.toBeNull();
    if (studio.ok) {
      expect(studio.state.overlays).toContainEqual(
        expect.objectContaining({
          name: 'brushStudio',
          props: { startOnPen: true, measuring: true, away: false }
        })
      );
    }

    await api.act({ type: 'closeOverlay', overlay: 'brushStudio' });
    expect(document.querySelector('dialog[aria-label="Brush studio"]')).toBeNull();

    // File menu popup.
    const fileMenu = await api.act({ type: 'openOverlay', overlay: 'fileMenu' });
    expect(fileMenu.ok).toBe(true);
    expect(document.querySelector('[role="menu"][aria-label="File"]')).not.toBeNull();
    await api.act({ type: 'closeOverlay', overlay: 'fileMenu' });
    expect(document.querySelector('[role="menu"][aria-label="File"]')).toBeNull();

    // Looks chooser popup for a look-capable part (`value:size`).
    const looks = await api.act({ type: 'openOverlay', overlay: 'popup', partId: 'p-size' });
    expect(looks.ok).toBe(true);
    expect(document.querySelector('[data-part-kind="Looks"]')).not.toBeNull();
    await api.act({ type: 'closeOverlay', overlay: 'popup' });
    expect(document.querySelector('[data-part-kind="Looks"]')).toBeNull();

    // Spawn menu requires edit mode first.
    const spawnBlocked = await api.act({ type: 'openOverlay', overlay: 'spawnMenu' });
    expect(spawnBlocked.ok).toBe(false);
    if (!spawnBlocked.ok) {
      expect(spawnBlocked.error.code).toBe('precondition_failed');
    }

    await api.act({ type: 'setEditing', editing: true });
    const spawnOpen = await api.act({ type: 'openOverlay', overlay: 'spawnMenu', at: { x: 400, y: 300 } });
    expect(spawnOpen.ok).toBe(true);
    if (spawnOpen.ok) {
      expect(spawnOpen.state.overlays).toContainEqual(
        expect.objectContaining({ name: 'spawnMenu', props: { at: { x: 400, y: 300 }, hidden: false, held: false } })
      );
    }

    // hitTest hits the spawn menu overlay at its anchor.
    expect(api.hitTest({ x: 400, y: 300 })).toMatchObject({
      hit: true,
      target: 'overlay',
      overlay: { name: 'spawnMenu' }
    });

    await api.act({ type: 'closeOverlay', overlay: 'spawnMenu' });
    expect(api.getUiState().overlays.some((overlay) => overlay.name === 'spawnMenu')).toBe(false);
  });

  it('selects, moves, resizes, spawns, removes parts, and switches workspaces identically to user actions', async () => {
    storeCustomBoard({
      panels: [
        {
          id: 'tools',
          at: { x: 0.05, y: 0.1 },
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

    // Select requires edit mode.
    const selectOutsideEdit = await api.act({ type: 'selectPart', partId: 'p-size' });
    expect(selectOutsideEdit.ok).toBe(false);
    if (!selectOutsideEdit.ok) {
      expect(selectOutsideEdit.error.code).toBe('precondition_failed');
    }

    await api.act({ type: 'setEditing', editing: true });
    const selected = await api.act({ type: 'selectPart', partId: 'p-size' });
    expect(selected.ok).toBe(true);
    if (selected.ok) {
      expect(selected.state.selection.partIds).toEqual(['p-size']);
      expect(selected.state.selection.sizablePartId).toBe('p-size');
      expect(selected.state.overlays.some((overlay) => overlay.name === 'selectionBar')).toBe(true);
      expect(document.querySelector('[data-part="p-size"]')?.hasAttribute('data-selected')).toBe(true);
    }

    // Resize `p-size` from 1x1 (knob) to 4x1 (slider) through the reducer's start-resize + pointer-up path.
    expect(api.getUiState().parts.find((part) => part.id === 'p-size')?.look).toBe('knob');
    const resized = await api.act({ type: 'resizePart', partId: 'p-size', span: { columns: 4, rows: 1 } });
    expect(resized.ok).toBe(true);
    if (resized.ok) {
      expect(resized.state.parts.find((part) => part.id === 'p-size')).toMatchObject({
        cell: { column: 2, row: 0, columns: 4, rows: 1 },
        look: 'slider'
      });
    }

    // Move `p-undo` onto (1, 0) where `p-redo` sits: `placePart` pushes `p-redo` aside without overlap.
    const moved = await api.act({ type: 'movePart', partId: 'p-undo', cell: { column: 1, row: 0 } });
    expect(moved.ok).toBe(true);
    if (moved.ok) {
      const undo = moved.state.parts.find((part) => part.id === 'p-undo')!;
      const redo = moved.state.parts.find((part) => part.id === 'p-redo')!;
      expect(undo.cell).toEqual({ column: 1, row: 0, columns: 1, rows: 1 });
      expect(redo.cell.column !== undo.cell.column || redo.cell.row !== undo.cell.row).toBe(true);
    }

    // Spawn a color swatch while catalog is open: places it, attaches its owned panel, and closes catalog.
    await api.act({ type: 'openOverlay', overlay: 'catalog', target: 'parts' });
    const spawned = await api.act({ type: 'spawnPart', kind: 'color:swatch' });
    expect(spawned.ok).toBe(true);
    expect(spawned.ok && spawned.createdPartId).toBeTruthy();
    if (spawned.ok) {
      expect(spawned.state.overlays.some((overlay) => overlay.name === 'catalog')).toBe(false);
      const swatch = spawned.state.parts.find((part) => part.id === spawned.createdPartId);
      expect(swatch).toMatchObject({ kind: 'color:swatch', visible: true });
      // Owned swatch folder panel was automatically created with child parts.
      const owned = spawned.state.panels.find((panel) => panel.owner === spawned.createdPartId);
      expect(owned).toBeDefined();
      expect(owned!.partIds.length).toBeGreaterThan(0);

      // Removing the swatch prunes both the swatch panel and its owned folder panel.
      const removed = await api.act({ type: 'removePart', partId: spawned.createdPartId! });
      expect(removed.ok).toBe(true);
      if (removed.ok) {
        expect(removed.state.parts.find((part) => part.id === spawned.createdPartId)).toBeUndefined();
        expect(removed.state.panels.find((panel) => panel.owner === spawned.createdPartId)).toBeUndefined();
      }
    }

    // Switch workspace through the `workspace.switch` operator.
    const switched = await api.act({ type: 'switchWorkspace', workspaceId: 'procreate' });
    expect(switched.ok).toBe(true);
    if (switched.ok) {
      expect(switched.state.workspace.id).toBe('procreate');
      expect(switched.state.workspace.name).toBe('Procreate-like');
      expect(switched.state.parts.some((part) => part.id === 'pc-layers')).toBe(true);
      expect(switched.state.selection.partIds).toEqual([]);
    }
  });

  it('produces identical board, selection, and overlay state to equivalent real user interactions', async () => {
    const initialBoard: Board = {
      panels: [
        {
          id: 'p1',
          at: { x: 0.05, y: 0.1 },
          parts: [
            { id: 'u-options', kind: 'action:options', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } },
            { id: 'u-undo', kind: 'action:undo', cell: { column: 1, row: 0 }, span: { columns: 1, rows: 1 } }
          ]
        },
        {
          id: 'p2',
          at: { x: 0.4, y: 0.1 },
          parts: [{ id: 'u-redo', kind: 'action:redo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } }]
        }
      ]
    };

    // Run 1: Real user DOM path (Options -> Edit layout -> tap part -> Put away -> switch workspace via Options).
    storeCustomBoard(initialBoard);
    mountStudio();
    const userApi = debugApi();
    document.querySelector<HTMLButtonElement>('[data-part="u-options"] button')!.click();
    flush();
    const userCatalogState = userApi.getUiState();
    [...document.querySelectorAll<HTMLButtonElement>('dialog[aria-label="Parts and Options"] button')]
      .find((el) => el.textContent?.trim() === 'Edit layout')!
      .click();
    flush();
    const userEditState = userApi.getUiState();

    // Tap `u-redo` in edit mode via real pointer events and click Put away in SelectionBar.
    const redoEl = document.querySelector<HTMLElement>('[data-part="u-redo"]')!;
    const sendPointer = (target: EventTarget, type: string, x: number, y: number) => {
      const event = new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      target.dispatchEvent(event);
      flush();
    };
    sendPointer(redoEl, 'pointerdown', 10, 10);
    sendPointer(window, 'pointerup', 10, 10);
    const userSelectedState = userApi.getUiState();

    [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Selected parts"] button')]
      .find((el) => el.textContent?.includes('Put away'))!
      .click();
    flush();
    const userAfterRemove = userApi.getUiState();

    // Clean up and start an identical fresh studio for Run 2: `act()` path.
    unmountStudio();
    document.body.replaceChildren();
    localStorage.clear();

    storeCustomBoard(initialBoard);
    mountStudio();
    const actApi = debugApi();

    const actCatalog = await actApi.act({ type: 'openOverlay', overlay: 'catalog', target: 'interface' });
    expect(actCatalog.ok).toBe(true);
    if (actCatalog.ok) {
      expect(actCatalog.state.overlays).toEqual(userCatalogState.overlays);
    }

    const actEdit = await actApi.act({ type: 'setEditing', editing: true });
    expect(actEdit.ok).toBe(true);
    if (actEdit.ok) {
      expect(actEdit.state.editing).toBe(userEditState.editing);
      expect(actEdit.state.overlays.map((o) => o.name)).toEqual(userEditState.overlays.map((o) => o.name));
    }

    const actSelected = await actApi.act({ type: 'selectPart', partId: 'u-redo' });
    expect(actSelected.ok).toBe(true);
    if (actSelected.ok) {
      expect(actSelected.state.selection).toEqual(userSelectedState.selection);
      expect(actSelected.state.overlays.map((o) => o.name)).toEqual(userSelectedState.overlays.map((o) => o.name));
    }

    const actAfterRemove = await actApi.act({ type: 'removePart', partId: 'u-redo' });
    expect(actAfterRemove.ok).toBe(true);
    if (actAfterRemove.ok) {
      expect(actAfterRemove.state.panels).toEqual(userAfterRemove.panels);
      expect(actAfterRemove.state.parts).toEqual(userAfterRemove.parts);
      expect(actAfterRemove.state.selection).toEqual(userAfterRemove.selection);
    }

    // Cross-panel move + floating plate spawn + spawn onto existing panel.
    const floating = await actApi.act({ type: 'spawnPart', kind: 'floating' });
    expect(floating.ok).toBe(true);
    expect(floating.ok && floating.createdPanelId).toBeTruthy();
    if (floating.ok) {
      const floatPanel = floating.state.panels.find((panel) => panel.id === floating.createdPanelId);
      expect(floatPanel).toMatchObject({ floating: true, partIds: [], visible: true });

      // Move `u-undo` from `p1` onto the new floating plate.
      const movedAcross = await actApi.act({
        type: 'movePart',
        partId: 'u-undo',
        panelId: floating.createdPanelId,
        cell: { column: 0, row: 0 }
      });
      expect(movedAcross.ok).toBe(true);
      if (movedAcross.ok) {
        expect(movedAcross.state.parts.find((part) => part.id === 'u-undo')).toMatchObject({
          panelId: floating.createdPanelId,
          floating: true,
          cell: { column: 0, row: 0, columns: 1, rows: 1 }
        });
      }

      // Spawn directly onto an existing panel at a specific cell.
      const spawnedOnPanel = await actApi.act({
        type: 'spawnPart',
        kind: 'action:fill',
        panelId: floating.createdPanelId,
        cell: { column: 1, row: 0 }
      });
      expect(spawnedOnPanel.ok).toBe(true);
      if (spawnedOnPanel.ok) {
        expect(spawnedOnPanel.state.parts.find((part) => part.id === spawnedOnPanel.createdPartId)).toMatchObject({
          panelId: floating.createdPanelId,
          kind: 'action:fill',
          cell: { column: 1, row: 0, columns: 1, rows: 1 }
        });
      }
    }
  });

  it('returns typed error results instead of throwing for unknown or malformed actions', async () => {
    mountStudio();
    const api = debugApi();

    const cases: { action: unknown; code: string }[] = [
      { action: null, code: 'invalid_action' },
      { action: { type: 'notARealAction' }, code: 'unknown_action' },
      { action: { type: 'openOverlay', overlay: 'bogusOverlay' }, code: 'unknown_overlay' },
      { action: { type: 'closeOverlay', overlay: 'bogusOverlay' }, code: 'unknown_overlay' },
      { action: { type: 'removePart', partId: 'does-not-exist' }, code: 'unknown_part' },
      { action: { type: 'movePart', partId: 'does-not-exist', cell: { column: 0, row: 0 } }, code: 'unknown_part' },
      {
        action: { type: 'movePart', partId: 'ps-undo', panelId: 'no-such-panel', cell: { column: 0, row: 0 } },
        code: 'unknown_panel'
      },
      { action: { type: 'movePart', partId: 'ps-undo', cell: { column: 1.5, row: 0 } }, code: 'invalid_action' },
      { action: { type: 'resizePart', partId: 'ps-undo', span: { columns: 0, rows: 1 } }, code: 'invalid_action' },
      { action: { type: 'resizePart', partId: 'missing', span: { columns: 2, rows: 2 } }, code: 'unknown_part' },
      { action: { type: 'spawnPart', kind: 'unknown:widget' }, code: 'unknown_kind' },
      { action: { type: 'switchWorkspace', workspaceId: 'blender' }, code: 'unknown_workspace' }
    ];

    for (const testCase of cases) {
      const result = await api.act(testCase.action as LegoUiAction);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe(testCase.code);
        expect(result.state).toBeDefined();
      }
    }
  });
});

describe('untracked reads and STRICT_READ_UNTRACKED safety', () => {
  it('emits zero STRICT_READ_UNTRACKED warnings and creates no reactive subscriptions when called inside tracking or strict scopes', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    mountStudio();
    const api = debugApi();

    // 1. Calling inside Solid 2's strict-read component-style scope must emit zero STRICT_READ_UNTRACKED warnings.
    const strictSnapshot = untrack(() => {
      const state = api.getUiState();
      api.hitTest({ x: 100, y: 100 });
      return state;
    }, '<StrictDebugCaller>');
    expect(strictSnapshot.parts.length).toBeGreaterThan(0);

    // 2. Calling inside a live effect must NOT subscribe that effect to any studio signals.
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

    // Mutate editing, catalog, and workspace signals; the effect above must NOT re-run.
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

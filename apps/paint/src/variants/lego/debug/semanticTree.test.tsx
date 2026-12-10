// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { ok } from 'neverthrow';
import { createEffect, createRoot, createSignal, flush, Show, untrack, useContext } from 'solid-js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaintDebugHost } from '../../../features/debug';
import type { EngineCommand, EngineHandlers } from '../../../features/engine';
import type { OperatorDispatchEvent } from '../../../features/operators';
import { path as propertyPath } from '../../../features/properties';
import type { PaintSession } from '../../../features/session';
import { settingsKeys, settingsStorageName } from '../../../shared/settings/settingsStore';
import type { Board } from '../board';
import { LegoStudio } from '../LegoStudio';
import {
  createSemanticTree,
  registerSemanticNode,
  semanticBoardId,
  semanticOverlayId,
  semanticPanelId,
  semanticPartId,
  SemanticTreeContext,
  type SemanticTree
} from './semanticTree';

const boardStorageName = settingsStorageName(settingsKeys.workspace.board);
const choiceStorageName = settingsStorageName(settingsKeys.workspace.choice);

const wiring = vi.hoisted(() => ({
  session: undefined as PaintSession | undefined
}));

vi.mock('@app-game/paint-core/preview/client', () => ({
  attachStrokePreview: () => ({ update: vi.fn(), pause: vi.fn(), dispose: vi.fn() })
}));

vi.mock('../../../features/abr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../features/abr')>()),
  AbrViewerDialog: (props: { open: boolean }) => (
    <dialog aria-label="ABR brush editor" open={props.open}>
      <header>ABR</header>
      <div>Viewer content</div>
    </dialog>
  )
}));

vi.mock('../../../features/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../features/session')>();
  return {
    ...actual,
    createPaintSession: (...args: Parameters<typeof actual.createPaintSession>) => {
      wiring.session = actual.createPaintSession(...args);
      return wiring.session;
    }
  };
});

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

const disposers: (() => void)[] = [];

beforeAll(() => {
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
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
  for (const dispose of disposers.splice(0)) {
    dispose();
  }

  flush();
  wiring.session = undefined;
  delete globalThis.__paintLegoDebug;
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('SemanticTree registry', () => {
  it('registers under the current Solid owner, cleans up on disposal, and handles id replacement safely', () => {
    const tree = createSemanticTree();
    const [shown, setShown] = createSignal(true);
    const host = document.createElement('div');
    document.body.append(host);

    let firstDispose!: () => void;
    let secondDispose!: () => void;

    disposers.push(
      render(
        () => (
          <SemanticTreeContext value={tree}>
            <Show when={shown()}>
              {(_visible) => {
                let element: HTMLDivElement | undefined;
                registerSemanticNode({
                  id: semanticOverlayId('sample'),
                  nodeKind: 'overlay',
                  role: 'dialog',
                  name: () => 'Sample overlay',
                  element: () => element,
                  meta: () => ({ overlay: 'sample' }),
                  actions: {}
                });
                return <div ref={element}>sample</div>;
              }}
            </Show>
          </SemanticTreeContext>
        ),
        host
      )
    );
    flush();

    expect(tree.byId('overlay:sample')?.name()).toBe('Sample overlay');
    expect(tree.list('overlay')).toHaveLength(1);

    setShown(false);
    flush();
    expect(tree.byId('overlay:sample')).toBeUndefined();
    expect(tree.list()).toEqual([]);

    // Replacing an id before the older registration cleans up must keep the newer node intact.
    createRoot((dispose) => {
      firstDispose = dispose;
      tree.register({
        id: 'part:dup',
        nodeKind: 'part',
        parentId: 'panel:p1',
        role: 'group',
        name: () => 'First',
        element: () => undefined,
        meta: () => ({ version: 1 }),
        actions: {}
      });
    });
    const unregisterFirst = tree.register({
      id: 'part:dup',
      nodeKind: 'part',
      parentId: 'panel:p1',
      role: 'group',
      name: () => 'Old',
      element: () => undefined,
      meta: () => ({ version: 2 }),
      actions: {}
    });
    const unregisterSecond = tree.register({
      id: 'part:dup',
      nodeKind: 'part',
      parentId: 'panel:p1',
      role: 'group',
      name: () => 'New',
      element: () => undefined,
      meta: () => ({ version: 3 }),
      actions: {}
    });
    secondDispose = unregisterSecond;

    firstDispose();
    unregisterFirst();
    expect(tree.byId('part:dup')?.name()).toBe('New');

    secondDispose();
    expect(tree.byId('part:dup')).toBeUndefined();
  });

  it('resolves DOM elements via WeakMap after late ref attachment, replacement, ancestor lookup, and cleanup', () => {
    const tree = createSemanticTree();
    let panelEl: HTMLDivElement | undefined;
    let partEl: HTMLDivElement | undefined;

    const unregisterPanel = tree.register({
      id: 'panel:p1',
      nodeKind: 'panel',
      parentId: 'board',
      role: 'group',
      name: () => 'Tool panel',
      element: () => panelEl,
      meta: () => ({}),
      actions: {}
    });
    const unregisterPart = tree.register({
      id: 'part:a',
      nodeKind: 'part',
      parentId: 'panel:p1',
      role: 'group',
      name: () => 'Undo',
      element: () => partEl,
      meta: () => ({}),
      actions: {}
    });

    // Attach DOM elements AFTER registration (matching Solid JSX setup order).
    panelEl = document.createElement('div');
    partEl = document.createElement('div');
    const nestedButton = document.createElement('button');
    partEl.append(nestedButton);
    panelEl.append(partEl);

    expect(tree.byElement(panelEl)?.id).toBe('panel:p1');
    expect(tree.byElement(partEl)?.id).toBe('part:a');
    expect(tree.byElement(nestedButton)).toBeUndefined();
    expect(tree.closest(nestedButton)?.id).toBe('part:a');
    expect(tree.children('board').map((node) => node.id)).toEqual(['panel:p1']);
    expect(tree.children('panel:p1').map((node) => node.id)).toEqual(['part:a']);

    // Replace the element without re-registering.
    const oldPartEl = partEl;
    const replacementEl = document.createElement('div');
    partEl = replacementEl;
    expect(tree.byElement(replacementEl)?.id).toBe('part:a');
    expect(tree.byElement(oldPartEl)).toBeUndefined();

    unregisterPart();
    expect(tree.byElement(replacementEl)).toBeUndefined();
    expect(tree.closest(panelEl)?.id).toBe('panel:p1');

    unregisterPanel();
    expect(tree.byElement(panelEl)).toBeUndefined();
  });

  it('performs all reads untracked with zero reactive subscriptions and zero STRICT_READ_UNTRACKED warnings', () => {
    const tree = createSemanticTree();
    const [label, setLabel] = createSignal('Size');
    const [active, setActive] = createSignal(false);
    const [el, setEl] = createSignal<HTMLElement>(document.createElement('div'));
    const actionSpy = vi.fn(() => label());

    const unregister = tree.register({
      id: 'part:size',
      nodeKind: 'part',
      parentId: 'panel:p1',
      role: 'group',
      name: () => label(),
      element: () => el(),
      fallbackRect: () => ({ left: 0, top: 0, width: active() ? 100 : 50, height: 40 }),
      zTier: () => (active() ? 5 : 0),
      meta: () => ({ active: active() }),
      property: () => (active() ? propertyPath.brush.size : undefined),
      ready: () => active(),
      actions: { run: actionSpy }
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const initialEl = untrack(el, false);
    let effectRuns = 0;

    createRoot((dispose) => {
      disposers.push(dispose);
      createEffect(
        () => {
          const node = tree.byId('part:size')!;
          void node.name();
          void node.element();
          void node.fallbackRect?.();
          void node.zTier?.();
          void node.meta();
          void node.property?.();
          void node.ready?.();
          void tree.byElement(initialEl);
          void tree.closest(initialEl);
          void node.actions.run?.();
        },
        () => {
          effectRuns += 1;
        }
      );
    });
    flush();
    expect(effectRuns).toBe(1);

    setLabel('Brush size');
    setActive(true);
    setEl(document.createElement('div'));
    flush();

    // Mutating signals read by the semantic node must NOT re-run the enclosing tracking effect.
    expect(effectRuns).toBe(1);

    // Calling queries inside a strict read scope must emit zero STRICT_READ_UNTRACKED warnings.
    untrack(() => {
      const node = tree.byId('part:size')!;
      expect(node.name()).toBe('Brush size');
      expect(node.meta()).toEqual({ active: true });
      expect(node.ready?.()).toBe(true);
      expect(node.zTier?.()).toBe(5);
      expect(node.property?.()).toEqual(propertyPath.brush.size);
      expect(tree.byElement(untrack(el, false))?.id).toBe('part:size');
      expect(node.actions.run?.()).toBe('Brush size');
    }, 'strict-semantic-read');

    const strictWarnings = warnSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .filter((message) => message.includes('STRICT_READ_UNTRACKED'));
    expect(strictWarnings).toEqual([]);

    unregister();
  });

  it('keeps SemanticTreeContext null outside a debug host (production / non-debug behavior)', () => {
    let observedContext: SemanticTree | null | undefined;
    createRoot((dispose) => {
      disposers.push(dispose);
      observedContext = useContext(SemanticTreeContext);
      registerSemanticNode({
        id: 'overlay:noop',
        nodeKind: 'overlay',
        role: 'dialog',
        name: () => 'Noop',
        element: () => undefined,
        meta: () => ({}),
        actions: {}
      });
    });
    expect(observedContext).toBeNull();

    // Mounting LegoStudio without PaintDebugHost leaves any external tree untouched.
    const externalTree = createSemanticTree();
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <SemanticTreeContext value={externalTree}>
            <LegoStudio />
          </SemanticTreeContext>
        ),
        host
      )
    );
    flush();
    expect(externalTree.list()).toEqual([]);
  });

  it('isolates nested LegoStudio instances so their semantic trees do not collide on ids', () => {
    seedBoard({
      panels: [
        {
          id: 'shared-panel',
          at: { x: 0.1, y: 0.1 },
          parts: [
            { id: 'shared-file', kind: 'action:file', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } },
            { id: 'shared-part', kind: 'action:undo', cell: { column: 1, row: 0 }, span: { columns: 1, rows: 1 } }
          ]
        }
      ]
    });

    const outerTree = createSemanticTree();
    const host = document.createElement('div');
    document.body.append(host);

    disposers.push(
      render(
        () => (
          <PaintDebugHost value={true}>
            <SemanticTreeContext value={outerTree}>
              <LegoStudio applicationControls={<LegoStudio />} />
            </SemanticTreeContext>
          </PaintDebugHost>
        ),
        host
      )
    );
    flush();

    const outerBoard = outerTree.byId(semanticBoardId)!;
    const outerBoardEl = outerBoard.element();
    const outerPanel = outerTree.byId(semanticPanelId('shared-panel'))!;
    const outerPart = outerTree.byId(semanticPartId('shared-part'))!;
    expect(outerBoardEl).toBeTruthy();

    // Opening FileMenu mounts the nested <LegoStudio /> inside the outer studio's SemanticTreeContext.
    expect((outerTree.byId(semanticPartId('shared-file'))!.actions.openPopup as () => boolean)()).toBe(true);
    flush();
    expect(document.querySelectorAll('[role="region"][aria-label="Tool board"]')).toHaveLength(2);

    // Outer studio's semantic nodes must not be overwritten by the nested studio.
    expect(outerTree.byId(semanticBoardId)).toBe(outerBoard);
    expect(outerTree.byId(semanticBoardId)?.element()).toBe(outerBoardEl);
    expect(outerTree.byId(semanticPanelId('shared-panel'))).toBe(outerPanel);
    expect(outerTree.byId(semanticPartId('shared-part'))).toBe(outerPart);

    // Closing FileMenu unmounts the nested studio without unregistering any outer node.
    outerTree.byId(semanticOverlayId('fileMenu'))!.actions.close!();
    flush();
    expect(document.querySelectorAll('[role="region"][aria-label="Tool board"]')).toHaveLength(1);
    expect(outerTree.byId(semanticBoardId)).toBe(outerBoard);
    expect(outerTree.byId(semanticPanelId('shared-panel'))).toBe(outerPanel);
    expect(outerTree.byId(semanticPartId('shared-part'))).toBe(outerPart);
  });
});

describe('LEGO studio semantic nodes, ARIA semantics, and studio operators', () => {
  it('reports operator refusals and handler exceptions through invoke', async () => {
    mountStudioWithTree();
    const api = globalThis.__paintLegoDebug!;
    await api.act({ type: 'setEditing', editing: true });
    const dispatch = vi.spyOn(wiring.session!.commands.operators, 'dispatch');
    const invoke = (nodeId: string, op: string) => api.act({ type: 'invoke', nodeId, op });
    for (const [nodeId, op] of [
      ['board', 'enterEdit'], ['board', 'exitEdit'], ['board', 'openCatalog'],
      ['overlay:editBar', 'openParts'], ['overlay:editBar', 'onDone']
    ] as const) {
      dispatch.mockResolvedValueOnce({ status: 'refused', code: 'disabled', requestId: op, reason: 'Editing is locked.' });
      expect(await invoke(nodeId, op)).toMatchObject({
        ok: false, error: { code: 'precondition_failed', message: 'Editing is locked.' }
      });
    }
    dispatch.mockRejectedValueOnce(new Error('Catalog failed to load.'));
    expect(await invoke('board', 'openCatalog')).toMatchObject({
      ok: false, error: { code: 'handler_failed', message: 'Catalog failed to load.' }
    });
  });

  it('registers board, panel, part, and every overlay kind with real handlers and ARIA attributes', () => {
    seedBoard({
      panels: [
        {
          id: 'main-panel',
          dock: 'left',
          at: { x: 0, y: 0 },
          parts: [
            { id: 'p-file', kind: 'action:file', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } },
            { id: 'p-size', kind: 'value:size', cell: { column: 1, row: 0 }, span: { columns: 4, rows: 1 } },
            { id: 'p-opacity', kind: 'value:opacity', cell: { column: 5, row: 0 }, span: { columns: 1, rows: 1 } },
            { id: 'p-swatch', kind: 'color:swatch', cell: { column: 6, row: 0 }, span: { columns: 1, rows: 1 } },
            {
              id: 'p-preset',
              kind: 'preset:builtin:soft-round',
              cell: { column: 7, row: 0 },
              span: { columns: 1, rows: 1 }
            },
            {
              id: 'p-square',
              kind: 'color:wheel',
              cell: { column: 8, row: 0 },
              span: { columns: 2, rows: 2 },
              looks: { '2x2': 'square' }
            },
            { id: 'p-palette', kind: 'color:palette', cell: { column: 10, row: 0 }, span: { columns: 2, rows: 1 } }
          ]
        },
        {
          id: 'swatch-folder',
          owner: 'p-swatch',
          at: { x: 0, y: 0 },
          parts: [{ id: 'p-hidden-hex', kind: 'color:hex', cell: { column: 0, row: 0 }, span: { columns: 3, rows: 1 } }]
        },
        {
          id: 'float-panel',
          floating: true,
          at: { x: 0.6, y: 0.2 },
          parts: [{ id: 'p-undo', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } }]
        }
      ]
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { tree } = mountStudioWithTree();
    const session = wiring.session!;

    // 1. Board & panel nodes + ARIA.
    const boardNode = tree.byId(semanticBoardId)!;
    expect(boardNode).toBeDefined();
    expect(boardNode.role).toBe('region');
    expect(boardNode.name()).toBe('Tool board');
    const boardEl = boardNode.element() as HTMLElement;
    expect(boardEl.getAttribute('role')).toBe('region');
    expect(boardEl.getAttribute('aria-label')).toBe('Tool board');
    expect(tree.byElement(boardEl)).toBe(boardNode);

    const mainPanelNode = tree.byId(semanticPanelId('main-panel'))!;
    const floatPanelNode = tree.byId(semanticPanelId('float-panel'))!;
    expect(mainPanelNode.parentId).toBe(semanticBoardId);
    expect(mainPanelNode.name()).toBe('Left docked panel');
    expect(mainPanelNode.zTier?.()).toBe(0);
    expect(floatPanelNode.name()).toBe('Floating panel');
    expect(floatPanelNode.zTier?.()).toBe(2);
    expect((mainPanelNode.element() as HTMLElement).getAttribute('role')).toBe('group');
    expect((mainPanelNode.element() as HTMLElement).getAttribute('aria-label')).toBe('Left docked panel');
    expect(tree.byId(semanticPanelId('swatch-folder'))).toBeUndefined();
    expect(tree.byId(semanticPartId('p-hidden-hex'))).toBeUndefined();

    // 2. Part nodes + PartDefinition.property + live ARIA attributes (including exact displayed slider values).
    expect(
      session.commands.operators.dispatch('brush.update', { size: 37, opacity: 0.42, color: '#336699' })
    ).toMatchObject({ status: 'committed' });
    flush();

    const sizePartNode = tree.byId(semanticPartId('p-size'))!;
    expect(sizePartNode.parentId).toBe(semanticPanelId('main-panel'));
    expect(sizePartNode.role).toBe('group');
    expect(sizePartNode.property?.()).toEqual(propertyPath.brush.size);
    const sizeWrapper = sizePartNode.element() as HTMLElement;
    expect(sizeWrapper.getAttribute('role')).toBeNull();
    expect(sizeWrapper.getAttribute('tabindex')).toBeNull();
    expect(sizeWrapper.getAttribute('aria-pressed')).toBeNull();
    const sizeSlider = sizeWrapper.querySelector<HTMLElement>('[role="slider"]')!;
    expect(sizeSlider.getAttribute('aria-valuemin')).toBe('1');
    expect(sizeSlider.getAttribute('aria-valuemax')).toBe('512');
    expect(sizeSlider.getAttribute('aria-valuenow')).toBe('37');
    expect(sizeSlider.getAttribute('aria-valuetext')).toBe('37');
    expect(sizeSlider.querySelector('[data-value-chip]')?.textContent).toBe('37');
    expect(sizeSlider.getAttribute('aria-disabled')).toBe('false');
    expect(tree.closest(sizeSlider)).toBe(sizePartNode);

    const opacityKnob = (tree.byId(semanticPartId('p-opacity'))!.element() as HTMLElement).querySelector<HTMLElement>(
      '[role="slider"]'
    )!;
    expect(opacityKnob.getAttribute('aria-valuemin')).toBe('1');
    expect(opacityKnob.getAttribute('aria-valuemax')).toBe('100');
    expect(opacityKnob.getAttribute('aria-valuenow')).toBe('42');
    expect(opacityKnob.getAttribute('aria-valuetext')).toBe('42%');
    expect(opacityKnob.getAttribute('aria-disabled')).toBe('false');

    const swatchButton = (tree.byId(semanticPartId('p-swatch'))!.element() as HTMLElement).querySelector<HTMLButtonElement>(
      'button'
    )!;
    expect(swatchButton.getAttribute('aria-expanded')).toBe('false');

    const presetButton = (tree.byId(semanticPartId('p-preset'))!.element() as HTMLElement).querySelector<HTMLButtonElement>(
      'button'
    )!;
    expect(['true', 'false']).toContain(presetButton.getAttribute('aria-pressed'));

    const squarePicker = (tree.byId(semanticPartId('p-square'))!.element() as HTMLElement).querySelector<HTMLElement>(
      '[aria-label="Saturation and brightness"]'
    )!;
    expect(squarePicker.getAttribute('role')).toBe('group');
    expect(squarePicker.getAttribute('aria-valuenow')).toBeNull();
    expect(squarePicker.getAttribute('aria-description')).toBe('Saturation 67%, brightness 60%');

    const paletteChips = [
      ...(tree.byId(semanticPartId('p-palette'))!.element() as HTMLElement).querySelectorAll<HTMLButtonElement>('button')
    ];
    expect(paletteChips.length).toBeGreaterThan(0);
    expect(paletteChips.every((chip) => ['true', 'false'].includes(chip.getAttribute('aria-pressed') ?? ''))).toBe(true);

    // 3. Swatch folder togglePanel action mounts/unmounts owned panel + child part and updates aria-expanded.
    const swatchNode = tree.byId(semanticPartId('p-swatch'))!;
    swatchNode.actions.togglePanel!();
    flush();
    expect(swatchButton.getAttribute('aria-expanded')).toBe('true');
    const folderNode = tree.byId(semanticPanelId('swatch-folder'))!;
    expect(folderNode.zTier?.()).toBe(5);
    expect(tree.byId(semanticPartId('p-hidden-hex'))?.parentId).toBe(semanticPanelId('swatch-folder'));
    swatchNode.actions.togglePanel!();
    flush();
    expect(swatchButton.getAttribute('aria-expanded')).toBe('false');
    expect(tree.byId(semanticPanelId('swatch-folder'))).toBeUndefined();

    // 4. FileMenu popup overlay via real part action + `.popup` group ARIA (no nested dialogs) + real close handler.
    const filePartNode = tree.byId(semanticPartId('p-file'))!;
    expect((filePartNode.actions.openPopup as () => boolean)()).toBe(true);
    flush();
    const fileMenuNode = tree.byId(semanticOverlayId('fileMenu'))!;
    expect(fileMenuNode).toBeDefined();
    expect(fileMenuNode.role).toBe('group');
    expect(fileMenuNode.name()).toBe('File menu');
    expect(fileMenuNode.zTier?.()).toBe(950);
    expect(fileMenuNode.ready?.()).toBe(true);
    const fileMenuEl = fileMenuNode.element() as HTMLElement;
    expect(fileMenuEl.getAttribute('role')).toBe('group');
    expect(fileMenuEl.getAttribute('aria-label')).toBe('File menu');
    fileMenuNode.actions.close!();
    flush();
    expect(tree.byId(semanticOverlayId('fileMenu'))).toBeUndefined();

    // 5. Modal overlays: catalog, brushStudio, abrViewer (stacking zTier + ready + close).
    expect(session.commands.operators.dispatch('studio.openBrushEditor')).toMatchObject({ status: 'committed' });
    flush();
    const studioNode = tree.byId(semanticOverlayId('brushStudio'))!;
    expect(studioNode.ready?.()).toBe(true);
    expect(studioNode.name()).toBe('Brush studio');

    expect(session.commands.operators.dispatch('studio.openCatalog')).toMatchObject({ status: 'committed' });
    flush();
    const catalogNode = tree.byId(semanticOverlayId('catalog'))!;
    expect(catalogNode.ready?.()).toBe(true);
    expect(catalogNode.meta()).toMatchObject({ overlay: 'catalog', target: 'parts' });
    expect(catalogNode.zTier?.()).toBeGreaterThan(studioNode.zTier?.() ?? 0);

    catalogNode.actions.close!();
    flush();
    expect(tree.byId(semanticOverlayId('catalog'))).toBeUndefined();
    studioNode.actions.close!();
    flush();
    expect(tree.byId(semanticOverlayId('brushStudio'))).toBeUndefined();

    expect(session.commands.operators.dispatch('studio.openAbrViewer')).toMatchObject({ status: 'committed' });
    flush();
    const abrNode = tree.byId(semanticOverlayId('abrViewer'))!;
    expect(abrNode.name()).toBe('ABR brush editor');
    expect(abrNode.ready?.()).toBe(true);
    abrNode.actions.close!();
    flush();
    expect(tree.byId(semanticOverlayId('abrViewer'))).toBeUndefined();

    // 6. Edit mode: editBar, edit-mode part wrapper ARIA, selectionBar + openLooks popup + Resize role, spawnMenu, discardCapsule.
    expect(session.commands.operators.dispatch('studio.editLayout')).toMatchObject({ status: 'committed' });
    flush();

    const editBarNode = tree.byId(semanticOverlayId('editBar'))!;
    expect(editBarNode.role).toBe('toolbar');
    expect(editBarNode.name()).toBe('Edit layout');
    expect(editBarNode.zTier?.()).toBe(930);
    expect(editBarNode.ready?.()).toBe(true);

    expect(sizePartNode.role).toBe('button');
    expect(sizeWrapper.getAttribute('role')).toBe('button');
    expect(sizeWrapper.getAttribute('tabindex')).toBe('0');
    expect(sizeWrapper.getAttribute('aria-label')).toBe('Size');
    expect(sizeWrapper.getAttribute('aria-pressed')).toBe('false');
    const sizePartFrame = sizeWrapper.querySelector('[data-part-kind]')!;
    expect(sizePartFrame.hasAttribute('inert')).toBe(true);
    expect(sizePartFrame.getAttribute('aria-hidden')).toBe('true');

    // Keyboard activation (Enter / Space) and synthetic AT click select edit-mode parts honestly.
    const opacityWrapper = tree.byId(semanticPartId('p-opacity'))!.element() as HTMLElement;
    opacityWrapper.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    flush();
    expect(opacityWrapper.getAttribute('aria-pressed')).toBe('true');
    expect(sizeWrapper.getAttribute('aria-pressed')).toBe('false');

    sizeWrapper.click();
    flush();
    expect(sizeWrapper.getAttribute('aria-pressed')).toBe('true');
    expect(opacityWrapper.getAttribute('aria-pressed')).toBe('false');

    // Pointer tap also keeps selecting size part -> selectionBar + non-button Resize handle appear.
    sizeWrapper.getBoundingClientRect = () => new DOMRect(40, 12, 180, 44);
    pointer(sizeWrapper, 'pointerdown', 60, 24);
    pointer(window, 'pointerup', 60, 24);
    flush();

    expect(sizeWrapper.getAttribute('aria-pressed')).toBe('true');
    const resizeHandle = document.querySelector<HTMLElement>('[aria-label="Resize"]')!;
    expect(resizeHandle.getAttribute('role')).toBeNull();

    const selectionBarNode = tree.byId(semanticOverlayId('selectionBar'))!;
    expect(selectionBarNode.role).toBe('toolbar');
    expect(selectionBarNode.name()).toBe('Selected parts');
    expect(selectionBarNode.zTier?.()).toBe(6);
    expect(selectionBarNode.ready?.()).toBe(true);
    expect(selectionBarNode.meta()).toMatchObject({ selectedIds: ['p-size'], looks: true });

    // Real openLooks handler opens the Looks popup overlay.
    expect((selectionBarNode.actions.openLooks as () => boolean)()).toBe(true);
    flush();
    const looksPopupNode = tree.byId(semanticOverlayId('popup'))!;
    expect(looksPopupNode.role).toBe('dialog');
    expect(looksPopupNode.name()).toBe('Look chooser');
    expect((looksPopupNode.element() as HTMLElement).getAttribute('role')).toBe('dialog');
    expect((looksPopupNode.element() as HTMLElement).getAttribute('aria-label')).toBe('Look chooser');
    looksPopupNode.actions.close!();
    flush();
    expect(tree.byId(semanticOverlayId('popup'))).toBeUndefined();

    // Open spawnMenu via contextmenu on bare board -> dialog ARIA + real close handler.
    const bare = boardEl.firstElementChild as HTMLElement;
    bare.dispatchEvent(new MouseEvent('contextmenu', { clientX: 400, clientY: 300, bubbles: true, cancelable: true }));
    flush();
    const spawnNode = tree.byId(semanticOverlayId('spawnMenu'))!;
    expect(spawnNode.role).toBe('dialog');
    expect(spawnNode.name()).toBe('Add part');
    expect(spawnNode.zTier?.()).toBe(940);
    expect(spawnNode.ready?.()).toBe(true);
    expect((spawnNode.element() as HTMLElement).getAttribute('role')).toBe('dialog');
    expect((spawnNode.element() as HTMLElement).getAttribute('aria-label')).toBe('Add part');
    spawnNode.actions.close!();
    flush();
    expect(tree.byId(semanticOverlayId('spawnMenu'))).toBeUndefined();

    // Start dragging a part past tap distance -> discardCapsule registers and unregisters on escape.
    pointer(sizeWrapper, 'pointerdown', 60, 24);
    pointer(window, 'pointermove', 260, 240);
    flush();
    const discardNode = tree.byId(semanticOverlayId('discardCapsule'))!;
    expect(discardNode.role).toBe('status');
    expect(discardNode.zTier?.()).toBe(955);
    expect(discardNode.ready?.()).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    flush();
    expect(tree.byId(semanticOverlayId('discardCapsule'))).toBeUndefined();

    // 7. EditBar real UI buttons dispatch studio.openCatalog and studio.exitEdit.
    const observed: OperatorDispatchEvent[] = [];
    session.commands.operators.observe((event) => observed.push(event));

    expect(session.commands.operators.dispatch('studio.openCatalog', { target: 'invalid' as never })).toMatchObject({
      status: 'refused',
      code: 'invalid-params'
    });

    const partsButton = [
      ...(tree.byId(semanticOverlayId('editBar'))!.element() as HTMLElement).querySelectorAll('button')
    ].find((button) => button.textContent?.includes('Parts'))!;
    partsButton.click();
    flush();
    expect(tree.byId(semanticOverlayId('catalog'))).toBeDefined();
    expect(observed.some((event) => event.id === 'studio.openCatalog' && event.outcome.status === 'committed')).toBe(true);
    tree.byId(semanticOverlayId('catalog'))!.actions.close!();
    flush();

    const doneButton = [
      ...(tree.byId(semanticOverlayId('editBar'))!.element() as HTMLElement).querySelectorAll('button')
    ].find((button) => button.textContent?.trim() === 'Done')!;
    doneButton.click();
    flush();
    expect(tree.byId(semanticOverlayId('editBar'))).toBeUndefined();
    expect(observed.some((event) => event.id === 'studio.exitEdit' && event.outcome.status === 'committed')).toBe(true);
    const liveSizeWrapper = tree.byId(semanticPartId('p-size'))!.element() as HTMLElement;
    expect(sizePartNode.role).toBe('group');
    expect(liveSizeWrapper.isConnected).toBe(true);
    expect(liveSizeWrapper.getAttribute('role')).toBeNull();
    expect(liveSizeWrapper.getAttribute('tabindex')).toBeNull();
    expect(liveSizeWrapper.getAttribute('aria-pressed')).toBeNull();

    // Verify zero STRICT_READ_UNTRACKED warnings across all queries and transitions.
    const strictWarnings = warnSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .filter((message) => message.includes('STRICT_READ_UNTRACKED'));
    expect(strictWarnings).toEqual([]);
  });
});

function seedBoard(board: Board) {
  localStorage.setItem(boardStorageName, JSON.stringify({ version: 5, board }));
  localStorage.setItem(choiceStorageName, JSON.stringify({ version: 1, active: 'custom' }));
}

function mountStudioWithTree() {
  const tree = createSemanticTree();
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(
      () => (
        <PaintDebugHost value={true}>
          <SemanticTreeContext value={tree}>
            <LegoStudio />
          </SemanticTreeContext>
        </PaintDebugHost>
      ),
      host
    )
  );
  flush();
  return { tree, host };
}

function pointer(target: EventTarget, type: string, x: number, y: number, pointerId = 1) {
  const event = new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  Object.defineProperty(event, 'pointerType', { value: 'mouse' });
  target.dispatchEvent(event);
  flush();
}

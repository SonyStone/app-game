// @vitest-environment jsdom
import { defaultCamera } from '@app-game/paint-core/camera';
import { createDocument } from '@app-game/paint-core/document';
import { defaultPaintSymmetry } from '@app-game/paint-core/symmetry';
import { render } from '@solidjs/web';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { err, ok } from 'neverthrow';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEffect, createSignal, flush, untrack } from 'solid-js';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { getBrushSetting } from '../../features/brush-editor';
import { hexToWheel, hsvToHex } from '../../features/color';
import { path as propertyPath } from '../../features/properties';
import type { EngineCommand, EngineHandlers } from '../../features/engine';
import type { OperatorDispatchEvent } from '../../features/operators';
import type { PaintSession } from '../../features/session';
import { settingsKeys, settingsStorageName, workspaceBoardKey } from '../../shared/settings/settingsStore';
import type { LegoServices } from './LegoServices';
import { LegoStudio } from './LegoStudio';
import { createGrid, defaultCell } from './grid';
import { boxSections, partDefaultSpan, partDefinition } from './parts';
import { valueParts } from './parts/values';

const boardStorageName = settingsStorageName(settingsKeys.workspace.board);
const choiceStorageName = settingsStorageName(settingsKeys.workspace.choice);
const kitsStorageName = settingsStorageName(settingsKeys.workspace.kits);
const optionsStorageName = settingsStorageName(settingsKeys.workspace.options);
const tileLookTrialStorageName = settingsStorageName(settingsKeys.workspace.tileLookTrial);
const procreateStorageName = settingsStorageName(workspaceBoardKey('procreate'));
const pinHintStorageName = settingsStorageName(settingsKeys.workspace.pinHintSeen);

const wiring = vi.hoisted(() => ({
  session: undefined as PaintSession | undefined,
  services: undefined as LegoServices | undefined,
  handlers: undefined as EngineHandlers | undefined,
  posted: [] as EngineCommand[],
  panel: undefined as (() => string | undefined) | undefined,
  partMounts: 0,
  invalidations: 0,
  colorReads: 0,
  recentInstances: 0,
  sampleUpdates: vi.fn(),
  failPutPreset: false,
  /** The region whose component throws as it mounts, for the boundary tests. */
  failing: undefined as 'board' | 'studio' | 'catalog' | 'abr' | undefined
}));

/** Replaces `name` of `module` with a stand-in that throws while `wiring.failing` is `region`. */
function failingIn<T extends Record<string, unknown>>(
  actual: T,
  name: keyof T & string,
  region: typeof wiring.failing
) {
  const component = actual[name] as (props: unknown) => unknown;
  return {
    ...actual,
    [name]: (props: unknown) => {
      if (wiring.failing === region) {
        throw new Error(`${name} failed in the test`);
      }

      return component(props);
    }
  };
}

// jsdom has no WebGPU: the face host takes layouts and draws nothing.
vi.mock('../../features/gpu-faces', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/gpu-faces')>()),
  createFaceHost: () => ({ update: vi.fn() })
}));
// Counts the face layout checks the studio asks for.
vi.mock('./GpuFace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./GpuFace')>();
  return {
    ...actual,
    createFaceBoard: (...args: Parameters<typeof actual.createFaceBoard>) => {
      const board = actual.createFaceBoard(...args);
      const invalidate = board.invalidate;
      board.invalidate = () => {
        wiring.invalidations += 1;
        invalidate();
      };
      return board;
    }
  };
});
vi.mock('./BoardView', async (importOriginal) =>
  failingIn(await importOriginal<typeof import('./BoardView')>(), 'BoardView', 'board')
);
// jsdom has no modal dialogs, and the viewer's editor is heavy: a bare dialog that follows `open` is enough here.
vi.mock('../../features/abr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/abr')>()),
  AbrViewerDialog: (props: { open: boolean }) => {
    if (wiring.failing === 'abr') {
      throw new Error('AbrViewerDialog failed in the test');
    }

    return <dialog aria-label="ABR brush editor" open={props.open} />;
  }
}));
vi.mock('./PartsTray', async (importOriginal) =>
  failingIn(await importOriginal<typeof import('./PartsTray')>(), 'PartsTray', 'catalog')
);
vi.mock('../../features/brush', async (importOriginal) =>
  failingIn(await importOriginal<typeof import('../../features/brush')>(), 'BrushStudioDialog', 'studio')
);

// Keep the real session and its signal setters; only replace the GPU transport unavailable in jsdom.
vi.mock('../../features/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../features/session')>();
  return {
    ...actual,
    createPaintSession: (...args: Parameters<typeof actual.createPaintSession>) => {
      wiring.panel = args[0]?.panel;
      wiring.session = actual.createPaintSession(...args);
      return wiring.session;
    }
  };
});
vi.mock('../../features/brush-library', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../features/brush-library')>();
  return {
    ...actual,
    createBrushStorage: (...args: Parameters<typeof actual.createBrushStorage>) => {
      const storage = actual.createBrushStorage(...args);
      return {
        ...storage,
        putPreset: (...putArgs: Parameters<typeof storage.putPreset>) =>
          wiring.failPutPreset ? Promise.resolve(false) : storage.putPreset(...putArgs)
      };
    }
  };
});
vi.mock('./LegoServices', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./LegoServices')>();
  return {
    ...actual,
    createLegoServices: (...args: Parameters<typeof actual.createLegoServices>) => {
      wiring.services = actual.createLegoServices(...args);
      return wiring.services;
    }
  };
});
vi.mock('./colorParts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./colorParts')>();
  return {
    ...actual,
    PairPart: (props: Parameters<typeof actual.PairPart>[0]) => {
      wiring.partMounts += 1;
      createEffect(
        () => props.colors,
        () => {
          wiring.colorReads += 1;
        }
      );
      return actual.PairPart(props);
    }
  };
});
vi.mock('../../features/color', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../features/color')>();
  return {
    ...actual,
    createRecentColors: () => {
      wiring.recentInstances += 1;
      return actual.createRecentColors();
    }
  };
});
vi.mock('@app-game/paint-core/preview/client', () => ({
  attachStrokePreview: () => ({ update: wiring.sampleUpdates, pause: vi.fn(), dispose: vi.fn() })
}));
vi.mock('../../features/engine/openPaintTransport', () => ({
  openPaintTransport: (_mode: unknown, _canvas: unknown, _init: unknown, handlers: EngineHandlers) => {
    wiring.handlers = handlers;
    return ok({
      post: vi.fn((command: EngineCommand) => {
        wiring.posted.push(command);
        if (command.type === 'dispose') {
          queueMicrotask(() => handlers.message({ type: 'disposed' }));
        }

        return ok();
      }),
      close: vi.fn()
    });
  }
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
});

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(768);
  wiring.partMounts = 0;
  wiring.colorReads = 0;
  wiring.recentInstances = 0;
  wiring.failing = undefined;
  wiring.posted.length = 0;
  wiring.sampleUpdates.mockClear();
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
  localStorage.setItem(boardStorageName, JSON.stringify({ version: 2, board: { panels: [] } }));
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  flush();
  wiring.session = undefined;
  wiring.services = undefined;
  wiring.failPutPreset = false;
  wiring.handlers = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it.each([
  { key: boardStorageName, payload: { version: 6, board: { panels: [] } }, label: 'Board' },
  { key: boardStorageName, payload: { version: 6 }, label: 'Board' },
  { key: kitsStorageName, payload: { version: 6, kits: [] }, label: 'Kit' },
  { key: kitsStorageName, payload: { version: 6 }, label: 'Kit' }
])('shows the real session notice for future $key data and keeps Edit reactive', ({ key, payload, label }) => {
  const raw = JSON.stringify(payload);
  localStorage.setItem(key, raw);
  mount();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(`${label} changes can't be saved`);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('newer Paint version');
  expect(wiring.session!.host.error()).toMatchObject({ kind: 'lego', code: 'storage' });
  expect(button('Edit')).toBeUndefined();
  enterEdit();
  expect(button('Done')).toBeDefined();
  click('Dismiss');
  expect(document.querySelector('[role="alert"]')).toBeNull();
  click('Done');
  expect(document.querySelector('[aria-label="Edit layout"]')).toBeNull();
  expect(localStorage.getItem(key)).toBe(raw);
});

it('keeps the app reactive with both future board and kit data', () => {
  localStorage.setItem(boardStorageName, '{"version":6}');
  localStorage.setItem(kitsStorageName, '{"version":6}');
  mount();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('newer Paint version');
  enterEdit();
  expect(button('Done')).toBeDefined();
});

it('shows a notice and keeps Edit reactive when a corrupt board cannot be backed up', () => {
  localStorage.setItem(boardStorageName, '{broken');
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });
  mount();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Board changes can't be saved");
  enterEdit();
  expect(button('Done')).toBeDefined();
  expect(localStorage.getItem(boardStorageName)).toBe('{broken');
});

it.each([
  { kind: 'canvas', saving: 'read-only' },
  { kind: 'engine', saving: 'read-only' },
  { kind: 'canvas', saving: 'failed' },
  { kind: 'engine', saving: 'failed' }
])('keeps an existing $kind failure and its recovery action when saving is $saving', ({ kind, saving }) => {
  if (saving === 'read-only') {
    localStorage.setItem(boardStorageName, JSON.stringify({ version: 6, board: { panels: [] } }));
  }

  mount();

  if (saving === 'read-only') {
    click('Dismiss');
  } else {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
  }

  if (kind === 'canvas') {
    wiring.handlers!.message({ type: 'error', recoverable: true, code: 'render', message: 'Canvas failed' });
  } else {
    wiring.handlers!.error({ kind: 'error', cause: new ErrorEvent('error', { message: 'Engine stopped' }) });
  }

  flush();
  const failure = wiring.session!.host.error();
  const action = kind === 'canvas' ? 'Restore renderer' : 'Restart engine';
  const title = kind === 'canvas' ? 'Canvas paused' : 'Drawing engine stopped';
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(title);
  expect(button(action)).toBeDefined();
  wiring.services!.operators.dispatch('studio.openOptions');
  flush();
  document.querySelector<HTMLButtonElement>('[data-item="workspaces"]')!.click();
  flush();
  click('Reset workspace');
  expect(wiring.session!.host.error()).toBe(failure);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(title);
  expect(button(action)).toBeDefined();
  click('Dismiss');
  click('Reset workspace');
  expect(wiring.session!.host.error()).toMatchObject({ kind: 'lego', code: 'storage' });
});

it('mounts no catalog content while closed, including after opening and closing it', () => {
  mount();
  enterEdit();
  expect(document.querySelector('dialog[aria-label="Parts and Options"]')).toBeNull();
  expect(document.querySelector('[class*="kitPreview"]')).toBeNull();
  const dialog = openParts();
  expect(dialog.querySelector('nav[aria-label="Parts and options"]')).not.toBeNull();
  dialog.querySelector<HTMLButtonElement>('[data-item="workspaces"]')!.click();
  flush();
  expect(button('Reset workspace')).toBeDefined();
  click('Done');
  expect(document.querySelector('dialog[aria-label="Parts and Options"]')).toBeNull();
  expect(button('Reset workspace')).toBeUndefined();
});

it('switches workspaces from Parts & Options at once, the dialog staying open', () => {
  mount();
  wiring.services!.operators.dispatch('studio.openOptions');
  flush();
  const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="Parts and Options"]')!;
  const items = [...dialog.querySelectorAll<HTMLElement>('nav [data-item]')].map((item) => item.dataset.item);
  expect(items.slice(0, 3)).toEqual(['file', 'workspaces', 'interface']);
  dialog.querySelector<HTMLButtonElement>('[data-item="workspaces"]')!.click();
  flush();
  const card = (id: string) => dialog.querySelector<HTMLButtonElement>(`[data-workspace="${id}"]`)!;
  expect(card('custom').getAttribute('aria-selected')).toBe('true');
  expect(card('photoshop').querySelector('svg')).not.toBeNull();

  card('photoshop').click();
  flush();
  expect(card('photoshop').getAttribute('aria-selected')).toBe('true');
  expect(card('custom').getAttribute('aria-selected')).toBe('false');
  expect(document.querySelector('dialog[aria-label="Parts and Options"]')).toBe(dialog);
  expect(document.querySelector('[data-part="ps-menu"]')).not.toBeNull();
  expect(JSON.parse(localStorage.getItem(choiceStorageName)!)).toEqual({ version: 1, active: 'photoshop' });
});

it('resets the active built-in workspace to its original from Workspaces', () => {
  const undo = { id: 'mine-undo', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } };
  const edited = { panels: [{ id: 'mine', at: { x: 0.5, y: 0.5 }, parts: [undo] }] };
  localStorage.setItem(procreateStorageName, JSON.stringify({ version: 5, board: edited }));
  localStorage.setItem(choiceStorageName, JSON.stringify({ version: 1, active: 'procreate' }));
  mount();
  expect(document.querySelector('[data-part="mine-undo"]')).not.toBeNull();
  wiring.services!.operators.dispatch('studio.openOptions');
  flush();
  document.querySelector<HTMLButtonElement>('[data-item="workspaces"]')!.click();
  flush();
  expect(document.querySelector('[data-workspace="procreate"]')?.textContent).toContain('Active');
  click('Reset workspace');
  expect(document.querySelector('[data-part="mine-undo"]')).toBeNull();
  expect(document.querySelector('[data-part="pc-menu"]')).not.toBeNull();
  expect(localStorage.getItem(procreateStorageName)).toBeNull();
  // Custom, the stored board, is untouched.
  expect(JSON.parse(localStorage.getItem(boardStorageName)!).board).toEqual({ panels: [] });
});

it('switches workspaces from the Workspace part’s list, which names the active one', () => {
  storeParts(['action:workspace']);
  mount();
  const part = document.querySelector<HTMLButtonElement>('[data-part="test-0"] button[aria-label="Workspace"]')!;
  expect(part.title).toBe('Workspace: Custom');
  part.click();
  flush();
  const list = document.querySelector<HTMLElement>('[role="listbox"][aria-label="Workspaces"]')!;
  const options = [...list.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(options.map((option) => option.textContent)).toEqual(['Photoshop-like', 'Procreate-like', 'Custom']);
  expect(options[2]!.getAttribute('aria-selected')).toBe('true');

  options[1]!.click();
  flush();
  expect(document.querySelector('[role="listbox"][aria-label="Workspaces"]')).toBeNull();
  expect(document.querySelector('[data-part="pc-menu"]')).not.toBeNull();
  expect(JSON.parse(localStorage.getItem(choiceStorageName)!).active).toBe('procreate');
});

it('dispatches workspace switching and Edit layout from Parts & Options', () => {
  storeParts(['action:options']);
  mount();
  const dispatch = vi.spyOn(wiring.session!.commands.operators, 'dispatch');
  const sheet = openOptions();
  sheet.querySelector<HTMLButtonElement>('[data-item="workspaces"]')!.click();
  flush();
  sheet.querySelector<HTMLButtonElement>('[data-workspace="procreate"]')!.click();
  flush();
  expect(dispatch).toHaveBeenCalledWith('workspace.switch', { id: 'procreate' }, { source: 'menu' });
  expect(sheet.querySelector('[data-workspace="procreate"]')?.getAttribute('aria-selected')).toBe('true');

  [...sheet.querySelectorAll('button')].find((el) => el.textContent?.trim() === 'Edit layout')!.click();
  flush();
  expect(dispatch).toHaveBeenCalledWith('studio.editLayout', undefined, { source: 'menu' });
  expect(optionsSheet()).toBeNull();
  expect(document.querySelector('[aria-label="Edit layout"]')).not.toBeNull();
});

it('posts shortcut undo and redo in order while the LEGO history buttons are disabled', async () => {
  storeParts(['action:undo', 'action:redo']);
  mount();
  await readyEngine();
  const session = wiring.session!;
  expect(session.document.engine.state()).toMatchObject({ canUndo: false, canRedo: false });
  for (const name of ['Undo', 'Redo']) {
    expect(document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)?.disabled).toBe(true);
  }

  const undo = pressShortcut('z', { ctrlKey: true });
  const redo = pressShortcut('y', { metaKey: true });
  expect(undo.defaultPrevented && redo.defaultPrevented).toBe(true);
  expect(wiring.posted.filter(({ type }) => type === 'operation')).toEqual([
    { type: 'operation', operation: { id: 'history.undo' }, requestId: expect.any(String) },
    { type: 'operation', operation: { id: 'history.redo' }, requestId: expect.any(String) }
  ]);
});

it('posts the save shortcut during brush restoration while the File menu is disabled', () => {
  storeParts(['action:file']);
  mount();
  wiring.handlers!.message({ type: 'ready' });
  flush();
  expect(wiring.session!.document.ready()).toBe(false);
  expect(pressShortcut('s', { ctrlKey: true }).defaultPrevented).toBe(true);
  expect(wiring.posted).toContainEqual({
    type: 'operation', operation: { id: 'file.download' }, requestId: expect.any(String)
  });
  document.querySelector<HTMLButtonElement>('[data-part-kind="action:file"] button')!.click();
  flush();
  expect(document.querySelector<HTMLButtonElement>('[role="menuitem"][disabled]')).not.toBeNull();
});

it('closes a polygon outline on Deselect while the Select All reply is pending', async () => {
  mount();
  await readyEngine();
  const session = wiring.session!;
  session.commands.operators.dispatch('selection.setTool', { tool: 'polygon' });
  session.tools.chooseTool('lasso');
  flush();
  const canvas = session.host.canvas()!;
  canvas.setPointerCapture = vi.fn();
  pointer(canvas, 'pointerdown', 8, 8);
  flush();
  expect(session.canvas.selection.drawing()).toBe(true);
  expect(pressShortcut('a', { ctrlKey: true }).defaultPrevented).toBe(true);
  expect(session.canvas.selection.isBusy()).toBe(true);
  expect(pressShortcut('d', { ctrlKey: true }).defaultPrevented).toBe(true);
  expect(session.canvas.selection.drawing()).toBe(false);
  expect(wiring.posted.filter((command) => command.type === 'edit' && command.edit === 'select')).toHaveLength(1);
});

it('sets the wand subtool immediately and keeps the current paint tool during a pending selection', async () => {
  mount();
  await readyEngine();
  pressShortcut('a', { ctrlKey: true });
  pressShortcut('w');
  expect(wiring.session!.canvas.selection.tool()).toBe('wand');
  expect(wiring.session!.tools.tool()).toBe('brush');
});

it('applies the current transform before a pending selection can block a tool switch', async () => {
  mount();
  await readyEngine();
  const session = wiring.session!;
  const starting = session.commands.operators.dispatch('transform.toggle');
  const request = wiring.posted.findLast((command) => command.type === 'edit' && command.edit === 'transform');
  if (request?.type !== 'edit' || request.requestId === undefined) {
    throw new Error('Expected a transform request');
  }

  wiring.handlers!.message({
    type: 'edited', requestId: request.requestId, previewOpId: 1,
    result: { ok: true, value: { bounds: { left: 0, top: 0, right: 32, bottom: 32 } } }
  });
  await starting;
  flush();
  expect(session.canvas.transform.active()).toBe(true);
  pressShortcut('a', { ctrlKey: true });
  pressShortcut('e');
  await vi.waitFor(() => expect(wiring.posted).toContainEqual(expect.objectContaining({
    type: 'edit', edit: 'transform', command: { phase: 'end' }
  })));
  expect(session.tools.tool()).toBe('brush');
});

it('shows the Fill note and opens Local Undo settings during the first pending selection', async () => {
  storeParts(['action:fill', 'action:local-undo']);
  mount();
  await readyEngine();
  pressShortcut('a', { ctrlKey: true });
  document.querySelector<HTMLButtonElement>('button[aria-label="Fill"]')!.click();
  flush();
  expect(document.body.textContent).toContain('Fill paints inside a selection');
  document.querySelector<HTMLButtonElement>('button[aria-label="Local undo"]')!.click();
  flush();
  expect(wiring.session!.host.windows.isOpen('local-undo')).toBe(true);
});

it('resets zoom and rotation precisely while the LEGO readouts are disabled within tolerance', () => {
  storeParts(['action:zoom', 'action:rotation']);
  mount();
  const session = wiring.session!;
  session.canvas.camera.navigate({ ...defaultCamera(), zoom: 1.002, angle: 0.002 });
  flush();
  for (const label of ['Reset zoom', 'Reset rotation']) {
    expect(document.querySelector<HTMLButtonElement>(`button[title="${label}"]`)?.disabled).toBe(true);
  }

  expect(pressShortcut('0', { ctrlKey: true }).defaultPrevented).toBe(true);
  expect(session.commands.operators.dispatch('camera.resetRotation', undefined, { source: 'debug' })).toMatchObject({
    status: 'committed'
  });
  flush();
  expect(session.canvas.camera.camera()).toMatchObject({ zoom: 1, angle: 0 });
});

it.each([
  // A size above the brush's maximum is refused outside the UI too; an opacity under the UI's 1% is not.
  { key: 'size', input: '9999', value: 512, initial: 18, invalid: 0, outsideUI: 6000, outcome: 'disabled', kept: 512 },
  { key: 'opacity', input: '0', value: 0.01, initial: 0.5, invalid: 1.01, outsideUI: 0, outcome: 'committed', kept: 0 }
] as const)('sends LEGO and debug $key edits to the same brush writer', (spec) => {
  const kind = `value:${spec.key}`;
  storeParts([kind]);
  const saved = JSON.parse(localStorage.getItem(boardStorageName)!);
  saved.board.panels[0].parts[0].span = { columns: 6, rows: 1 };
  localStorage.setItem(boardStorageName, JSON.stringify(saved));
  mount();
  const session = wiring.session!;
  const events: OperatorDispatchEvent[] = [];
  session.commands.operators.observe((event) => events.push(event));
  const id = spec.key === 'size' ? 'brush.setSize' : 'brush.setOpacity';
  const args = (value: number) => ({ [spec.key]: value });
  const edit = (value: number) => session.commands.operators.dispatch(id, args(value), { source: 'debug' });
  const part = document.querySelector<HTMLElement>(`[data-part-kind="${kind}"]`)!;

  typeValue(part, spec.input);
  expect(session.tools.current()[spec.key]).toBe(spec.value);

  edit(spec.initial);
  flush();
  expect(edit(spec.value)).toMatchObject({ status: 'committed' });
  flush();
  expect(session.tools.current()[spec.key]).toBe(spec.value);

  expect(edit(spec.invalid)).toMatchObject({ status: 'refused', code: 'invalid-params' });
  const outside = edit(spec.outsideUI);
  expect(outside).toMatchObject(spec.outcome === 'disabled'
    ? { status: 'refused', code: 'disabled' }
    : { status: 'committed' });
  flush();
  expect(session.tools.current()[spec.key]).toBe(spec.kept);
  expect(events.map(({ id, source, params, outcome }) => [id, source, params, outcome.status === 'refused' ? outcome.code : outcome.status])).toEqual([
    [id, 'part', args(spec.value), 'committed'],
    [id, 'debug', args(spec.initial), 'committed'],
    [id, 'debug', args(spec.value), 'committed'],
    [id, 'debug', undefined, 'invalid-params'],
    [id, 'debug', args(spec.outsideUI), spec.outcome]
  ]);
});

it('scales the eraser slot through the bracket shortcut without moving brush opacity into that slot', () => {
  mount();
  const session = wiring.session!;
  session.tools.chooseTool('eraser');
  session.commands.operators.dispatch('tool.setEraserMode', { mode: 'clear' });
  flush();
  const events: OperatorDispatchEvent[] = [];
  session.commands.operators.observe((event) => events.push(event));
  session.commands.operators.dispatch('brush.setSize', { size: 500 }, { source: 'debug' });
  session.commands.operators.dispatch('brush.setOpacity', { opacity: 0.41 }, { source: 'debug' });
  flush();
  expect(session.tools.brushTools.erasesWithBrush()).toBe(true);
  expect(session.tools.current()).toMatchObject({ size: 500, opacity: 0.41 });
  pressShortcut(']', { code: 'BracketRight' });
  expect(session.tools.current().size).toBe(512);
  expect(events.at(-1)).toMatchObject({ id: 'brush.scaleSize', params: { factor: 1.25 }, source: 'shortcut' });
  session.commands.operators.dispatch('tool.setEraserMode', { mode: 'preset' });
  flush();
  expect(session.tools.current().opacity).not.toBe(0.41);
  session.tools.chooseTool('brush');
  flush();
  expect(session.tools.current().size).not.toBe(512);
  expect(session.tools.current().opacity).toBe(0.41);
});

it('uses the same camera commands for readout presses, zoom shortcuts and debug dispatches', () => {
  storeParts(['action:zoom', 'action:rotation']);
  mount();
  const session = wiring.session!;
  const initial = { x: 40, y: -15, zoom: 2, angle: Math.PI / 6, mirrored: true };
  const events: OperatorDispatchEvent[] = [];
  session.commands.operators.observe((event) => events.push(event));
  const reset = (key: 'Zoom' | 'Rotation') => {
    session.canvas.camera.navigate(initial);
    flush();
    const id = `camera.reset${key}`;
    document.querySelector<HTMLButtonElement>(`button[title="Reset ${key.toLowerCase()}"]`)!.click();
    flush();
    const viaPart = session.canvas.camera.camera();
    session.canvas.camera.navigate(initial);
    flush();
    session.commands.operators.dispatch(id, undefined, { source: 'debug' });
    flush();
    expect(session.canvas.camera.camera()).toEqual(viaPart);
    expect(events.splice(0).filter((event) => event.id === id).map(({ id, source, outcome }) => [id, source, outcome.status])).toEqual([
      [id, 'part', 'committed'],
      [id, 'debug', 'committed']
    ]);
    return viaPart;
  };

  expect(reset('Zoom')).toEqual({ ...initial, zoom: 1 });
  expect(reset('Rotation')).toEqual({ ...initial, angle: 0 });
  expect(pressShortcut('=', { ctrlKey: true }).defaultPrevented).toBe(true);
  expect(session.canvas.camera.camera()).toEqual({ ...initial, angle: 0, zoom: 2.5 });
  expect(events.at(-1)).toMatchObject({ id: 'camera.zoomBy', source: 'shortcut', params: { factor: 1.25 } });
  session.commands.operators.dispatch('camera.toggleMirror', undefined, { source: 'debug' });
  flush();
  expect(session.canvas.camera.camera()).toEqual({ ...initial, angle: 0, zoom: 2.5, mirrored: false });
  expect(events.at(-1)).toMatchObject({ id: 'camera.toggleMirror', source: 'debug', outcome: { status: 'committed' } });
});

it('returns a modal refusal when a pending selection blocks layer edits and import', async () => {
  mount();
  await readyEngine();
  const session = wiring.session!;
  pressShortcut('a', { ctrlKey: true });
  for (const [id, params] of [
    ['layer.add', undefined],
    ['file.import', { file: new Blob(['drawing']) }],
    ['file.placeImage', { file: new File(['image'], 'image.png') }],
    ['file.download', undefined]
  ] as const) {
    expect(await session.commands.operators.dispatch(id, params, { source: 'debug' })).toMatchObject({
      status: 'refused', code: 'modal', reason: expect.stringMatching(/selection/i)
    });
  }

  expect(wiring.posted.filter(({ type }) => type === 'operation')).toEqual([]);
  expect(wiring.posted.filter(({ type }) => type === 'edit')).toHaveLength(1);
  expect(session.host.error()).toBeUndefined();
});

it('waits for the import reply and reports the engine failure', async () => {
  mount();
  await readyEngine();
  const session = wiring.session!;
  const outcome = session.commands.operators.dispatch('file.import', { file: new Blob(['corrupt']) });
  const command = wiring.posted.findLast((entry) => entry.type === 'operation' && entry.operation.id === 'file.import');
  if (command?.type !== 'operation') {
    throw new Error('Expected an import request');
  }

  expect(session.host.error()).toBeUndefined();
  wiring.handlers!.message({
    type: 'operated', requestId: command.requestId,
    result: { ok: true, value: { status: 'rolled-back', reason: 'Corrupt drawing' } }
  });
  wiring.handlers!.message({ type: 'error', recoverable: false, message: 'Corrupt drawing' });
  expect(await outcome).toEqual({ status: 'rolled-back', reason: 'Corrupt drawing', requestId: command.requestId });
  flush();
  expect(session.host.error()?.message).toBe('Corrupt drawing');
});

it('posts LEGO opacity and blend changes while the connected engine prepares brushes', () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  storeParts(['value:layer-opacity', 'layers:blend']);
  const saved = JSON.parse(localStorage.getItem(boardStorageName)!);
  saved.board.panels[0].parts[0].looks = { '2x1': 'number' };
  localStorage.setItem(boardStorageName, JSON.stringify(saved));
  mount();
  const session = wiring.session!;
  wiring.handlers!.message({ type: 'ready' });
  flush();
  expect(session.document.ready()).toBe(false);
  const id = session.document.engine.state().activeId;
  const opacity = document.querySelector<HTMLInputElement>('[data-part-kind="value:layer-opacity"] input')!;
  opacity.value = '50';
  opacity.dispatchEvent(new Event('change', { bubbles: true }));
  opacity.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  flush();

  document.querySelector<HTMLButtonElement>('[aria-label="Layer blend mode"]')!.click();
  flush();
  document.querySelector<HTMLButtonElement>('[role="option"][data-item="multiply"]')!.click();
  flush();

  expect(wiring.posted.filter(({ type }) => type === 'operation')).toEqual([
    { type: 'operation', requestId: expect.any(String), operation: {
      id: 'layer.action', params: { type: 'update', id, patch: { opacity: 0.5 } }
    } },
    { type: 'operation', requestId: expect.any(String), operation: {
      id: 'layer.action', params: { type: 'update', id, patch: { blend: 'multiply' } }
    } }
  ]);
});

it('switching workspaces closes the popup and drops the selection, staying in edit mode', () => {
  storeParts(['action:workspace', 'color:pair']);
  mount();
  document.querySelector<HTMLButtonElement>('[data-part="test-0"] button')!.click();
  flush();
  expect(document.querySelector('[role="listbox"][aria-label="Workspaces"]')).not.toBeNull();
  wiring.services!.workspace.workspaces!.switchTo('photoshop');
  flush();
  expect(document.querySelector('[role="listbox"][aria-label="Workspaces"]')).toBeNull();

  wiring.services!.workspace.workspaces!.switchTo('custom');
  flush();
  enterEdit();
  const part = document.querySelector<HTMLElement>('[data-part="test-1"]')!;
  part.getBoundingClientRect = () => new DOMRect(12, 12, 92, 44);
  pointer(part, 'pointerdown', 25, 25);
  pointer(window, 'pointerup', 25, 25);
  expect(document.querySelector('[aria-label="Selected parts"]')).not.toBeNull();
  // Mid-drag too: a press that has not ended is dropped with the board it began on.
  pointer(part, 'pointerdown', 25, 25);
  wiring.services!.workspace.workspaces!.switchTo('procreate');
  flush();
  pointer(window, 'pointermove', 300, 300);
  pointer(window, 'pointerup', 300, 300);
  expect(document.querySelector('[aria-label="Selected parts"]')).toBeNull();
  expect(button('Done')).toBeDefined();
  expect(document.querySelector('[data-part="pc-menu"]')).not.toBeNull();
  expect(JSON.parse(localStorage.getItem(boardStorageName)!).board.panels[0].parts).toHaveLength(2);
  expect(localStorage.getItem(procreateStorageName)).toBeNull();
});

it('keeps a board part mounted through an edit tap', () => {
  storeParts(['color:pair']);
  mount();
  enterEdit();
  const mounted = wiring.partMounts;
  const part = document.querySelector<HTMLElement>('[data-part="test-0"]')!;
  part.getBoundingClientRect = () => new DOMRect(12, 12, 92, 44);
  pointer(part, 'pointerdown', 25, 25);
  pointer(window, 'pointerup', 25, 25);
  expect(wiring.partMounts).toBe(mounted);
  expect(document.querySelector('[data-part="test-0"]')).toBe(part);
});

it('a size change neither reruns color-only parts nor repaints preset samples', async () => {
  storeParts(['color:pair', 'preset:builtin:soft-round']);
  mount();
  // The fake transport is not ready, so resource restoration cannot replace the brush during the count.
  await vi.waitFor(() => expect(wiring.sampleUpdates).toHaveBeenCalled());
  const reads = wiring.colorReads;
  const paints = wiring.sampleUpdates.mock.calls.length;
  wiring.session!.commands.operators.dispatch('brush.update', { size: 137 });
  flush();
  await Promise.resolve();
  expect(wiring.colorReads).toBe(reads);
  expect(wiring.sampleUpdates).toHaveBeenCalledTimes(paints);
  wiring.session!.commands.operators.dispatch('brush.update', { color: '#abcdef' });
  flush();
  await vi.waitFor(() => expect(wiring.sampleUpdates.mock.calls.length).toBeGreaterThan(paints));
  expect(wiring.colorReads).toBeGreaterThan(reads);
});

it('LEGO and the mixing window share one session-owned recent-color list', () => {
  storeParts(['color:hex', 'color:history']);
  mount();
  wiring.session!.host.windows.open('palette');
  flush();
  expect(wiring.recentInstances).toBe(1);
  const hex = document.querySelector<HTMLInputElement>('[aria-label="Hex color"]')!;
  hex.value = '#123456';
  hex.dispatchEvent(new Event('change', { bubbles: true }));
  flush();
  expect(wiring.session!.tools.recentColors.colors()).toEqual(['#123456']);
  expect(document.querySelector('[aria-label="Load #123456"]')).not.toBeNull();
  wiring.session!.tools.recentColors.remember('#abcdef');
  flush();
  document.querySelector<HTMLButtonElement>('[aria-label="Load #123456"]')!.click();
  flush();
  expect(wiring.session!.tools.recentColors.colors()).toEqual(['#123456', '#abcdef']);
  expect(document.querySelector('[aria-label="Color history"] [title="#abcdef"]')).not.toBeNull();
  expect(wiring.recentInstances).toBe(1);
});

it('uses the session wheel settings and preserves OKLCH intent through black without read-time mutation', () => {
  mount();
  const { color } = wiring.services!;
  expect(color.oklch.settings).toBe(wiring.session!.tools.colorWheel.settings);
  expect(color.recent).toBe(wiring.session!.tools.recentColors);
  expect(color.coolorus).toBe(wiring.session!.tools.coolorus);
  const red = hexToWheel('#e0703a');
  color.oklch.edit({ ...red, l: 0 });
  flush();
  const black = color.oklch.wheel();
  expect(color.oklch.wheel()).toBe(black);
  expect(black).toEqual({ ...red, l: 0 });
  wiring.session!.commands.operators.dispatch('brush.update', { size: 137 });
  flush();
  expect(color.oklch.wheel()).toBe(black);
  color.oklch.edit({ ...black, l: red.l });
  flush();
  expect(wiring.services!.properties.bind(propertyPath.color.value).read()).toBe('#e0703a');
});

it('keeps the hue and saturation through black, remembers a settled color, and Cancel restores the color', () => {
  mount();
  const session = wiring.session!;
  const services = wiring.services!;
  const frame = (kind: string) => ({
    width: 140,
    height: 44,
    open: false,
    kind,
    span: { columns: 3, rows: 1 },
    look: 'slider',
    mode: 'live' as const,
    command:
      <Args extends unknown[]>(command: (...args: Args) => unknown) =>
      (...args: Args) => {
        command(...args);
      },
    onPopup: vi.fn(),
    onOpen: vi.fn(),
    onDone: vi.fn()
  });
  const part = (kind: string) => valueParts.find((definition) => definition.kind === kind)!.needs(services, frame(kind));
  const hue = part('value:hue');
  const brightness = part('value:brightness');
  session.tools.setColor('#ff0000');
  flush();

  hue.onStart();
  hue.onNumberCommit(200);
  flush();
  expect(session.tools.current().color).toBe(hsvToHex({ h: 200, s: 1, v: 1 }));
  brightness.onStart();
  brightness.onNumberCommit(0);
  flush();
  expect(session.tools.current().color).toBe('#000000');
  expect(hue.number).toBe(200);
  brightness.onStart();
  brightness.onNumberCommit(100);
  flush();
  expect(session.tools.current().color).toBe(hsvToHex({ h: 200, s: 1, v: 1 }));
  expect(session.tools.recentColors.colors().slice(0, 3)).toEqual([hsvToHex({ h: 200, s: 1, v: 1 }), '#000000']);

  // A live drag cancelled mid-way puts back the color it started from.
  hue.onStart();
  hue.onInput(0.5);
  flush();
  expect(session.tools.current().color).not.toBe(hsvToHex({ h: 200, s: 1, v: 1 }));
  hue.onCancel();
  flush();
  expect(session.tools.current().color).toBe(hsvToHex({ h: 200, s: 1, v: 1 }));
  expect(hue.number).toBe(200);
});

it('session color commands keep picker and mixing-palette policies distinct', () => {
  mount();
  const session = wiring.session!;
  session.tools.chooseTool('lasso');
  flush();
  session.tools.setColor('#abcdef');
  flush();
  expect(session.tools.tool()).toBe('lasso');
  session.tools.loadColor('#123456');
  flush();
  expect(session.tools.tool()).toBe('brush');
  session.tools.chooseTool('eraser');
  flush();
  session.tools.setColor('#654321');
  flush();
  expect(session.tools.tool()).toBe('brush');
});

it('disables symmetry until the restored document accepts commands, including after a renderer failure', async () => {
  storeParts(['action:symmetry', 'action:symmetry']);
  const saved = JSON.parse(localStorage.getItem(boardStorageName)!);
  // Three cells wide and two high: room for the list of modes under the toggle at the default cell.
  saved.board.panels[0].parts[1].span = { columns: 3, rows: 2 };
  localStorage.setItem(boardStorageName, JSON.stringify(saved));
  mount();
  const session = wiring.session!;
  const chooser = document.querySelector<HTMLSelectElement>('[aria-label="Paint symmetry mode"]')!;
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Symmetry"]')];

  // The worker reports document state before ready; restored layers alone cannot authorize edits.
  wiring.handlers!.message({
    type: 'state',
    document: createDocument().state(),
    camera: defaultCamera(),
    features: { symmetry: { ...defaultPaintSymmetry(), mode: 'mandala' } },
    saved: true,
    saveState: 'saved'
  });
  flush();
  expect(session.document.engine.state().layers).toHaveLength(1);
  expect(session.document.canUpdateSymmetry()).toBe(false);
  expect(chooser.value).toBe('mandala');
  expect(chooser.disabled).toBe(true);

  for (const button of buttons) {
    expect(button.disabled).toBe(true);
    button.click();
  }

  flush();
  expect(session.document.symmetry.symmetry().mode).toBe('mandala');
  wiring.handlers!.message({ type: 'ready' });
  flush();
  expect(chooser.disabled).toBe(true);
  await vi.waitFor(() => {
    flush();
    expect(chooser.disabled).toBe(false);
  });
  chooser.value = 'off';
  chooser.dispatchEvent(new Event('change', { bubbles: true }));
  flush();
  expect(session.document.symmetry.symmetry().mode).toBe('off');

  for (const button of buttons) {
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-pressed')).toBe('false');
  }

  buttons[0]!.click();
  flush();
  expect(chooser.value).toBe('vertical');
  wiring.handlers!.message({ type: 'error', recoverable: true, message: 'Renderer stopped' });
  flush();
  expect(chooser.disabled).toBe(true);

  for (const button of buttons) {
    expect(button.disabled).toBe(true);
  }
});

it('applies a centered Mandala through the LEGO selector and debug with one feature command each', async () => {
  storeParts(['action:symmetry']);
  const saved = JSON.parse(localStorage.getItem(boardStorageName)!);
  saved.board.panels[0].parts[0].span = { columns: 3, rows: 2 };
  localStorage.setItem(boardStorageName, JSON.stringify(saved));
  mount();
  const session = wiring.session!;
  const chooser = document.querySelector<HTMLSelectElement>('[aria-label="Paint symmetry mode"]')!;
  const events: OperatorDispatchEvent[] = [];
  session.commands.operators.observe((event) => events.push(event));
  const edit = () => session.commands.operators.dispatch('symmetry.setMode', { mode: 'mandala' }, { source: 'debug' });
  expect(chooser.disabled).toBe(true);
  expect(edit()).toMatchObject({ status: 'refused', code: 'disabled' });
  expect(wiring.posted.filter(isFeatureCommand)).toHaveLength(0);

  await readyEngine();
  session.canvas.camera.navigate({ ...defaultCamera(), x: 25, y: -40 });
  // The first simulated state reply below echoes the published camera as the restored view.
  flush();
  const start = { ...defaultPaintSymmetry(), x: 10, y: 20, segments: 12 };
  const sent = () => wiring.posted.filter(isFeatureCommand).length;
  function isFeatureCommand(command: EngineCommand) {
    return command.type === 'operation' && command.operation.id === 'document.configureFeature';
  }
  // Every published feature so far, so each reply carries its siblings like the engine's state event does.
  let published: Record<string, unknown> = {};
  const replyFeature = () => {
    const command = wiring.posted.findLast((entry) => entry.type === 'operation');
    if (command?.type !== 'operation' || command.operation.id !== 'document.configureFeature') {
      throw new Error('Expected a correlated feature command');
    }

    const { feature, command: value } = command.operation.params;
    const document = session.document.engine.state();
    wiring.handlers!.message({
      type: 'state', document: { ...document, revision: document.revision + 1 }, camera: session.canvas.camera.camera(),
      features: published = { ...published, [feature]: value }, saved: true, saveState: 'saved'
    });
    wiring.handlers!.message({
      type: 'operated', requestId: command.requestId, result: { ok: true, value: { status: 'committed' } }
    });
  };
  const setupSymmetry = async () => {
    const outcome = session.commands.operators.dispatch('symmetry.configure', start);
    replyFeature();
    await outcome;
    flush();
  };
  await setupSymmetry();
  const before = sent();
  chooser.value = 'mandala';
  chooser.dispatchEvent(new Event('change', { bubbles: true }));
  flush();
  const viaPart = session.document.symmetry.symmetry();
  expect(viaPart).toMatchObject({ mode: 'mandala', segments: 10, x: 25, y: -40 });
  expect(sent()).toBe(before + 1);
  replyFeature();
  expect(document.querySelector('[aria-label="Paint symmetry guide"]')).not.toBeNull();

  await setupSymmetry();
  const outcome = edit();
  replyFeature();
  expect(await outcome).toMatchObject({ status: 'committed' });
  flush();
  expect(session.document.symmetry.symmetry()).toEqual(viaPart);
  expect(sent()).toBe(before + 3);
  expect(events.filter(({ id }) => id === 'symmetry.setMode').map(({ id, source, outcome }) => [id, source, outcome.status])).toEqual([
    ['symmetry.setMode', 'debug', 'refused'],
    ['symmetry.setMode', 'part', 'committed'],
    ['symmetry.setMode', 'debug', 'committed']
  ]);
});

it.each(['file', 'brushes'])('records the actual %s part popup name', (name) => {
  storeParts([`action:${name}`]);
  mount();
  expect(wiring.panel?.()).toBeUndefined();
  document.querySelector<HTMLButtonElement>(`[data-part-kind="action:${name}"] button`)!.click();
  flush();
  expect(wiring.panel?.()).toBe(`action:${name}`);
  enterEdit();
  expect(wiring.panel?.()).toBeUndefined();
});

it('records a value popup using its part kind', () => {
  storeParts(['value:size']);
  const saved = JSON.parse(localStorage.getItem(boardStorageName)!);
  saved.board.panels[0].parts[0].span = { columns: 1, rows: 1 };
  localStorage.setItem(boardStorageName, JSON.stringify(saved));
  mount();
  const knob = document.querySelector('[data-part-kind="value:size"] [role="slider"]')!;
  pointer(knob, 'pointerdown', 0, 0);
  pointer(knob, 'pointerup', 0, 0);
  expect(wiring.panel?.()).toBe('value:size');
});

it("shows the brush's stroke preview above the studio's categories", () => {
  storeParts(['action:brush-editor']);
  mount();
  const dialog = openStudio();

  // The preview is the caller's: the dialog once lost it while its other pages were rearranged.
  expect(dialog.querySelector('[class*="studioPreview"]')!.childElementCount).toBeGreaterThan(0);
});

it('a studio row and the board part of one setting are the same control and show one value', () => {
  storeParts(['action:brush-editor', 'value:brush:flow']);
  const saved = JSON.parse(localStorage.getItem(boardStorageName)!);
  // As long as the studio's row, so both show the name beside the value.
  saved.board.panels[0].parts[1].span = { columns: 6, rows: 1 };
  localStorage.setItem(boardStorageName, JSON.stringify(saved));
  mount();
  const dialog = openStudio();
  const board = document.querySelector('[data-panel="test-panel"]')!;
  const slider = (root: Element) =>
    root.querySelector<HTMLElement>('[data-part-kind="value:brush:flow"] [role="slider"]')!;
  const shown = () => [board, dialog].map((root) => slider(root).getAttribute('aria-valuenow'));
  // The studio row is the part itself: the same slider, with the board part's label and value chips.
  expect(slider(dialog).className).toBe(slider(board).className);
  expect(slider(dialog).textContent).toBe(slider(board).textContent);

  pointer(slider(dialog), 'pointerdown', 0.2, 0);
  pointer(slider(dialog), 'pointerup', 0.2, 0);
  expect(wiring.session!.tools.current().flow).toBeCloseTo(0.21, 2);
  expect(shown()).toEqual(['21', '21']);
  expect(slider(board).textContent).toContain('21%');
  expect(slider(dialog).textContent).toBe(slider(board).textContent);

  pointer(slider(board), 'pointerdown', 0.6, 0);
  pointer(slider(board), 'pointerup', 0.6, 0);
  expect(shown()).toEqual(['60', '60']);
  expect(slider(dialog).textContent).toBe(slider(board).textContent);
  // One input: no number field beside the slider; the slider's value chip opens number entry.
  expect(dialog.querySelector('[data-part-kind="value:brush:flow"] input')).toBeNull();
  expect(slider(dialog).querySelector('[data-value-chip]')).not.toBeNull();
});

it("lifts a part of the setting by its studio row's grip onto the board, out of the studio's way, without Edit", () => {
  storeParts(['action:brush-editor']);
  // A full-screen layout, so the board maps the drop to a place on it; the cancel capsule along the top.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.getAttribute('role') === 'status' && this.textContent?.includes('Drop to')) {
      return new DOMRect(400, 14, 220, 44);
    }

    return new DOMRect(0, 0, 1024, 768);
  });
  mount(28);
  const dialog = openStudio();
  const grip = dialog.querySelector<HTMLElement>('[aria-label="Put Flow on the board"]')!;
  expect(document.querySelector('[data-panel] [data-part-kind="value:brush:flow"]')).toBeNull();

  pointer(grip, 'pointerdown', 20, 200);
  expect(dialog.hasAttribute('data-away')).toBe(false);
  pointer(grip, 'pointermove', 300, 400);
  expect(dialog.hasAttribute('data-away')).toBe(true);
  pointer(grip, 'pointermove', 420, 420);
  pointer(grip, 'pointerup', 420, 420);

  expect(dialog.hasAttribute('data-away')).toBe(false);
  const landed = document.querySelector<HTMLElement>('[data-panel] [data-part-kind="value:brush:flow"]')!;
  expect(landed).not.toBeNull();
  // Just long enough for its name beside its value chip, one cell high: five cells for "Flow" and "100%".
  expect(landed.closest<HTMLElement>('[data-part]')!.style.width).toBe('156px');
  expect(landed.closest<HTMLElement>('[data-part]')!.style.height).toBe('28px');
  expect(landed.querySelector('[role="slider"]')!.textContent).toMatch(/^Flow\d+%$/);
  expect(document.querySelector('[aria-label="Edit layout"]')).toBeNull();
  expect(dialog.querySelector('[aria-label="Put Flow on the board (already on the board)"]')).not.toBeNull();
  expect(dialog.querySelector('[aria-label="Put Opacity on the board"]')).not.toBeNull();
});

it("puts a studio row's grip inside its row, the setting's sliders fused into one group", () => {
  storeParts(['action:brush-editor']);
  mount();
  const dialog = openStudio();
  const rows = ['Size', 'Opacity', 'Flow'].map(
    (name) => dialog.querySelector<HTMLElement>(`[aria-label^="Put ${name} on the board"]`)!.parentElement!
  );

  // One element is the row's tile: the grip at its left end, then the part across the rest.
  for (const [at, row] of rows.entries()) {
    expect(row.children).toHaveLength(2);
    expect(row.firstElementChild!.matches('button[aria-label^="Put "]')).toBe(true);
    expect(
      row.lastElementChild!.querySelector(
        `[data-part-kind="${['value:size', 'value:opacity', 'value:brush:flow'][at]}"]`
      )
    ).not.toBeNull();
  }

  // Photoshop's blend mode stands between Size and Opacity, so Size is a group of its own.
  expect(rows[0]!.parentElement!.dataset.family).toBe('slider');
  expect([...rows[0]!.parentElement!.children]).toEqual([rows[0]]);
  expect(rows[1]!.parentElement!.dataset.family).toBe('slider');
  expect([...rows[1]!.parentElement!.children]).toEqual(rows.slice(1));

  // The row draws the tile and its corners; the grip takes the left ones and the part the right ones, with no gap.
  const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'LegoStudio.module.css'), 'utf8');
  const rule = (selector: string) => new RegExp(`^${selector} \\{([\\s\\S]*?)^\\}`, 'm').exec(css)![1]!;
  expect(rule('\\.studioSetting')).toMatch(/background: var\(--lego-tile\);/);
  expect(rule('\\.studioSetting')).toMatch(
    /border-radius: var\(--studio-row-top\) var\(--studio-row-top\) var\(--studio-row-bottom\) var\(--studio-row-bottom\);/
  );
  expect(rule('\\.studioSetting')).not.toMatch(/(^|\s)gap:/m);
  expect(rule('\\.studioGrip')).toMatch(
    /border-radius: var\(--studio-row-top\) 0 0 var\(--studio-row-bottom\);\s+background: transparent;/
  );
  expect(rule('\\.studioTile')).toMatch(
    /\.studioSetting > & \{\s+border-radius: 0 var\(--studio-row-top\) var\(--studio-row-bottom\) 0;/
  );
});

it('the slider of a studio row moves the value but never lifts a part', () => {
  storeParts(['action:brush-editor']);
  mount();
  const dialog = openStudio();
  const slider = dialog.querySelector<HTMLElement>('[data-part-kind="value:brush:flow"] [role="slider"]')!;
  pointer(slider, 'pointerdown', 0.5, 0);
  pointer(slider, 'pointermove', 0.9, 300);
  expect(dialog.hasAttribute('data-away')).toBe(false);
  pointer(slider, 'pointerup', 0.9, 300);
  expect(wiring.session!.tools.current().flow).toBeCloseTo(0.9, 1);
  expect(document.querySelector('[data-panel] [data-part-kind="value:brush:flow"]')).toBeNull();
});

it('shows missing-part placeholders for retired brush pressure settings on saved boards', () => {
  const kinds = ['minimum', 'maximum', 'firmness'].map((field) => `value:brush:pressure-${field}`);
  storeParts(kinds);
  mount();
  for (const kind of kinds) {
    expect(document.querySelector(`[aria-label="Missing part: ${kind}"]`)).not.toBeNull();
  }
});

it("edits the pen's curve in the studio's Pen page and on the board as one, and Cancel restores it", () => {
  localStorage.setItem(
    boardStorageName,
    JSON.stringify({
      version: 2,
      board: {
        panels: [
          {
            id: 'test-panel',
            at: { x: 12, y: 12 },
            parts: [
              {
                id: 'settings',
                kind: 'action:brush-editor',
                cell: { column: 0, row: 0 },
                span: { columns: 2, rows: 1 }
              },
              // Stored before the brush's three-handle curve became the pen's: it loads as the pen's curve.
              {
                id: 'curve',
                kind: 'value:brush:pressure-curve',
                cell: { column: 0, row: 1 },
                span: { columns: 6, rows: 6 }
              }
            ]
          }
        ]
      }
    })
  );
  mount(28);
  const calibration = wiring.session!.host.pressureCalibration;
  expect(calibration.calibration()).toBeUndefined();
  const dialog = openStudio();
  const entry = penEntry(dialog);
  // Uncalibrated, pressure reaches brushes unchanged: a straight line, not "Off".
  expect(entry.textContent).toContain('Linear');
  entry.click();
  flush();
  const studio = () => dialog.querySelector('[data-pen-pane] svg[aria-label="Pressure curve"]')!;
  const board = () =>
    [...document.querySelectorAll('[data-panel] svg[aria-label="Pressure curve"]')].find(
      (element) => !dialog.contains(element)
    )!;
  const points = (graph: Element) => graph.querySelectorAll('[data-point]').length;
  expect(dialog.querySelector('[data-pen-pane] h2')!.textContent).toBe('Pen pressure');
  expect([points(studio()), points(board())]).toEqual([2, 2]);

  // A key in the studio moves the pen's last point, and the board's graph shows it.
  studio()
    .querySelector('[data-point="1"]')!
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }));
  flush();
  expect(calibration.curve().points[1]).toEqual({ x: 0.9, y: 1 });
  expect(board().querySelector('[data-point="1"]')!.getAttribute('aria-label')).toContain('pen 90%');
  expect(entry.textContent).toContain('2 points');

  // A press on the board's curve adds a point, which the studio's graph shows; strokes map through it at once.
  graphPointer(board(), 'pointerdown', 0.45, 0.5);
  graphPointer(board(), 'pointerup', 0.45, 0.5);
  expect([points(studio()), points(board())]).toEqual([3, 3]);
  expect(entry.textContent).toContain('3 points');
  expect(calibration.mapPressure(0.45)).toBeCloseTo(calibration.curve().points[1]!.y, 3);

  // A point's value in the studio opens the keypad; what it commits moves the point on the board too.
  studio().querySelector('[data-point="1"]')!.dispatchEvent(new FocusEvent('focus'));
  flush();
  const brushValue = studio().querySelector<SVGElement>('[data-entry][aria-label^="Brush pressure"]')!;
  brushValue.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  flush();
  const keypad = dialog.querySelector<HTMLElement>('[popover][role="dialog"]')!;
  expect(keypad.getAttribute('aria-label')).toBe('Brush');
  for (const key of ['7', '0']) {
    keypad.querySelector<HTMLButtonElement>(`[data-key="${key}"]`)!.click();
    flush();
  }
  [...keypad.querySelectorAll('button')].find((element) => element.textContent === 'OK')!.click();
  flush();
  expect(calibration.curve().points[1]!.y).toBe(0.7);
  expect(board().querySelector('[data-point="1"]')!.getAttribute('aria-label')).toContain('brush 70%');

  // The page's grip knows the curve is on the board, and puts another there at six by six with 28 px cells.
  const grip = dialog.querySelector<HTMLElement>(
    '[aria-label="Put Pen pressure on the board (already on the board)"]'
  )!;
  grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  flush();
  const placed = [...document.querySelectorAll<HTMLElement>('[data-panel] [data-part-kind="value:pen-pressure-curve"]')]
    .map((element) => element.closest<HTMLElement>('[data-part]')!)
    .filter((part) => part.closest('[data-panel]')!.getAttribute('data-panel') !== 'test-panel');
  expect(placed).toHaveLength(1);
  expect([placed[0]!.style.width, placed[0]!.style.height]).toEqual(['188px', '188px']);

  // Cancel puts the pen back as it was when the studio opened: uncalibrated.
  click('Cancel');
  expect(document.querySelector('dialog[aria-label="Brush studio"]')).toBeNull();
  expect(calibration.calibration()).toBeUndefined();
  expect(points(board())).toBe(2);
});

it("keeps the pen's curve on Done, and Cancel returns to the curve the studio opened with", () => {
  storeParts(['action:brush-editor']);
  mount();
  const calibration = wiring.session!.host.pressureCalibration;
  const opened = {
    points: [
      { x: 0.05, y: 0 },
      { x: 0.5, y: 0.6 },
      { x: 0.9, y: 1 }
    ]
  };
  calibration.save(opened);
  flush();
  let dialog = openStudio();
  expect(penEntry(dialog).textContent).toContain('3 points');
  penEntry(dialog).click();
  flush();
  const graph = () => dialog.querySelector('[data-pen-pane] svg[aria-label="Pressure curve"]')!;
  const nudge = () => {
    graph()
      .querySelector('[data-point="1"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true }));
    flush();
  };
  nudge();
  expect(calibration.curve().points[1]!.y).toBe(0.7);
  click('Done');
  expect(calibration.curve().points[1]!.y).toBe(0.7);

  dialog = openStudio();
  penEntry(dialog).click();
  flush();
  nudge();
  expect(calibration.curve().points[1]!.y).toBe(0.8);
  // Reset makes the pen uncalibrated at once; Cancel brings back the curve Done kept.
  dialog.querySelector<HTMLButtonElement>('[aria-label="Reset pen pressure"]')!.click();
  flush();
  expect(calibration.calibration()).toBeUndefined();
  click('Cancel');
  expect(calibration.curve().points[1]!.y).toBe(0.7);
});

it('saves the edited brush as a new one from the studio header, goes on with it, and Cancel returns to it as saved', async () => {
  storeParts(['action:brush-editor']);
  mount();
  const { brushTools: tools, library, choosePreset } = wiring.session!.tools;
  const { operators } = wiring.session!.commands;
  await readyEngine();
  await choosePreset('builtin:soft-round', 'brush');
  // Changed on the board before the studio opened; the studio then makes the brush 48 px.
  operators.dispatch('brush.update', { size: 40 });
  flush();
  const before = tools.rememberedChanges('builtin:soft-round');
  const dialog = openStudio();
  const title = () => dialog.querySelector('h1')!.textContent;
  await studioSize(48);
  expect(title()).toBe('Soft round');

  // Naming asks in place, offering the next free name, selected so typing replaces it; Escape ends only the naming.
  saveAsNew(dialog);
  let field = nameField(dialog)!;
  expect(field.value).toMatch(/^Soft round \d+$/);
  expect(library.presets().map(({ name }) => name)).not.toContain(field.value);
  expect(document.activeElement).toBe(field);
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length]);
  expect(button('Cancel')).toBeUndefined();
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  field.dispatchEvent(escape);
  flush();
  // Kept from the dialog, whose Escape would close the studio.
  expect(escape.defaultPrevented).toBe(true);
  expect(nameField(dialog)).toBeNull();
  expect(dialog.isConnected).toBe(true);
  expect(title()).toBe('Soft round');

  saveAsNew(dialog);
  field = nameField(dialog)!;
  field.value = 'Scattered round';
  field.dispatchEvent(new InputEvent('input', { bubbles: true }));
  flush();
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await vi.waitFor(() => {
    flush();
    expect(title()).toBe('Scattered round');
  });
  expect(nameField(dialog)).toBeNull();
  const copy = library.find(tools.preset())!;
  expect(copy).toMatchObject({ name: 'Scattered round', derivedFrom: 'builtin:soft-round' });
  expect(tools.brush().size).toBe(48);
  expect(tools.rememberedChanges('builtin:soft-round')).toEqual(before);

  // Cancel returns to the new brush as it was saved, not to the original.
  await studioSize(60);
  click('Cancel');
  expect(document.querySelector('dialog[aria-label="Brush studio"]')).toBeNull();
  expect(tools.preset()).toBe(copy.id);
  expect(tools.brush().size).toBe(48);

  // Done keeps later edits as ever.
  openStudio();
  await studioSize(70);
  click('Done');
  expect(tools.preset()).toBe(copy.id);
  expect(tools.brush().size).toBe(70);
});

it('keeps the original brush and the naming when the new brush cannot be saved, and tells why', async () => {
  storeParts(['action:brush-editor']);
  mount();
  const { brushTools: tools, library, choosePreset } = wiring.session!.tools;
  await readyEngine();
  await choosePreset('builtin:soft-round', 'brush');
  flush();
  const opened = tools.brush().size;
  const dialog = openStudio();
  await studioSize(48);
  const count = library.presets().length;
  wiring.failPutPreset = true;

  saveAsNew(dialog);
  const offered = nameField(dialog)!.value;
  nameField(dialog)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await vi.waitFor(() => {
    flush();
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(`“${offered}” could not be saved on this device.`);
  });
  expect(nameField(dialog)?.value).toBe(offered);
  expect(dialog.querySelector('h1')!.textContent).toBe('Soft round');
  expect(tools.preset()).toBe('builtin:soft-round');
  expect(library.presets()).toHaveLength(count);

  // Cancel still returns to the brush as the studio opened it.
  dialog.querySelector<HTMLButtonElement>('[aria-label="Cancel new brush"]')!.click();
  flush();
  click('Cancel');
  expect(tools.brush().size).toBe(opened);
});

it("shows the pen's raw pressure on the pad as a dot on every copy of the curve, and its strokes as a histogram", () => {
  localStorage.setItem(
    boardStorageName,
    JSON.stringify({
      version: 2,
      board: {
        panels: [
          {
            id: 'test-panel',
            at: { x: 12, y: 12 },
            parts: [
              {
                id: 'settings',
                kind: 'action:brush-editor',
                cell: { column: 0, row: 0 },
                span: { columns: 2, rows: 1 }
              },
              {
                id: 'curve',
                kind: 'value:pen-pressure-curve',
                cell: { column: 0, row: 1 },
                span: { columns: 6, rows: 6 }
              }
            ]
          }
        ]
      }
    })
  );
  mount();
  const dialog = openStudio();
  penEntry(dialog).click();
  flush();
  const markers = () => document.querySelectorAll('svg[aria-label="Pressure curve"] circle[class*="marker"]').length;
  const bars = () => histogramBars(dialog.querySelector('[data-pen-pane]')!);
  expect([markers(), bars()]).toEqual([0, 0]);
  // jsdom lays nothing out, so the pad draws no canvas of its own: a canvas stands in for its paper.
  const paper = document.createElement('canvas');
  dialog.querySelector('[aria-label="Drawing pad"] > div')!.append(paper);
  const pen = (type: string, extra: Record<string, unknown>) => {
    const event = new MouseEvent(type, { bubbles: true });
    for (const [key, value] of Object.entries({ pointerId: 7, pointerType: 'pen', ...extra })) {
      Object.defineProperty(event, key, { value });
    }

    paper.dispatchEvent(event);
    flush();
  };
  pen('pointerdown', { pressure: 0.4, timeStamp: 0, buttons: 1 });
  expect(markers()).toBe(2);
  const samples = Array.from({ length: 50 }, (_, index) => ({ timeStamp: index * 4, pressure: 0.4, buttons: 1 }));
  pen('pointermove', { ...samples.at(-1), getCoalescedEvents: () => samples });
  pen('pointerup', { pressure: 0, timeStamp: 200 });
  expect(markers()).toBe(0);
  expect(bars()).toBe(1);

  // A new visit starts with an empty histogram.
  click('Done');
  const again = openStudio();
  penEntry(again).click();
  flush();
  expect(histogramBars(again.querySelector('[data-pen-pane]')!)).toBe(0);
});

it('runs the calibration steps on the Pen page from its Measure button, and offers the curve in the box', () => {
  storeParts(['action:brush-editor']);
  mount();
  const dialog = openStudio();
  penEntry(dialog).click();
  flush();
  dialog.querySelector<HTMLButtonElement>('[aria-label="Measure pen pressure"]')!.click();
  flush();
  const pane = dialog.querySelector('[data-pen-pane]')!;
  expect(pane.querySelector('[aria-current="step"]')?.getAttribute('aria-label')).toBe('As usual');
  // The graph stays above the steps, which draw on the pad and have no canvas of their own.
  expect(pane.querySelector('svg[aria-label="Pressure curve"]')).not.toBeNull();
  expect(pane.querySelector('[data-pen-measure] canvas')).toBeNull();
  expect(wiring.session!.host.windows.isOpen('pressure')).toBe(false);
  pane.querySelector<HTMLButtonElement>('[data-pen-measure] button[aria-label="Cancel"]')!.click();
  flush();
  expect(pane.querySelector('[aria-current="step"]')).toBeNull();
  expect(pane.querySelector('svg[aria-label="Pressure curve"]')).not.toBeNull();
  click('Done');

  const tools = boxSections.find((section) => section.id === 'Tools')!.kinds;
  expect(tools.indexOf('value:pen-pressure-curve')).toBe(tools.indexOf('action:pressure') + 1);
  expect(partDefinition('value:brush:pressure-curve')?.kind).toBe('value:pen-pressure-curve');
});

it('opens the studio on the Pen page from the Pressure calibration part, never the old window', () => {
  storeParts(['action:pressure']);
  mount();
  document.querySelector<HTMLButtonElement>('[data-part-kind="action:pressure"] button')!.click();
  flush();
  const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="Brush studio"]')!;
  expect(dialog).not.toBeNull();
  expect(dialog.querySelector('[data-pen-pane] svg[aria-label="Pressure curve"]')).not.toBeNull();
  expect(penEntry(dialog).getAttribute('aria-current') ?? penEntry(dialog).getAttribute('aria-selected')).toBeTruthy();
  expect(dialog.querySelector('[aria-current="step"]')).toBeNull();
  expect(wiring.session!.host.windows.isOpen('pressure')).toBe(false);
  click('Done');

  // The Brush settings part still opens the studio on its first category.
  storeParts(['action:brush-editor']);
  dispose?.();
  mount();
  expect(openStudio().querySelector('[data-pen-pane]')).toBeNull();
});

it("measures from the board's curve in the studio, on its pad, and Cancel brings back the curve it opened with", () => {
  storeParts(['action:brush-editor', 'value:pen-pressure-curve']);
  const stored = JSON.parse(localStorage.getItem(boardStorageName)!);
  stored.board.panels[0].parts[1].span = { columns: 6, rows: 6 };
  stored.board.panels[0].parts[1].cell = { column: 0, row: 1 };
  localStorage.setItem(boardStorageName, JSON.stringify(stored));
  mount();
  const calibration = wiring.session!.host.pressureCalibration;
  const opened = {
    points: [
      { x: 0.05, y: 0 },
      { x: 0.5, y: 0.6 },
      { x: 0.9, y: 1 }
    ]
  };
  calibration.save(opened);
  flush();
  document.querySelector<HTMLButtonElement>('[data-panel] [aria-label="Measure pen pressure"]')!.click();
  flush();
  const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="Brush studio"]')!;
  const pane = dialog.querySelector('[data-pen-pane]')!;
  const steps = () =>
    [...pane.querySelectorAll('ol[aria-label="Steps"] > li')].map((step) => step.getAttribute('aria-current'));
  const meter = () => Number(pane.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow'));
  const bars = () => histogramBars(pane);
  expect(steps()).toEqual(['step', null, null]);
  expect(wiring.session!.host.windows.isOpen('pressure')).toBe(false);
  // No sentence tells what to do: the steps' block has no text at all.
  expect(pane.querySelector('[data-pen-measure]')!.textContent!.trim()).toBe('');

  // jsdom lays nothing out, so the pad draws no canvas of its own: a canvas stands in for its paper.
  const paper = document.createElement('canvas');
  dialog.querySelector('[aria-label="Drawing pad"] > div')!.append(paper);
  const stroke = (pressure: (t: number) => number, pointerType = 'pen') => {
    const samples = Array.from({ length: 250 }, (_, index) => ({
      timeStamp: index * 4,
      pressure: pressure(index / 249),
      buttons: 1
    }));
    const send = (type: string, extra: Record<string, unknown>) => {
      const event = new MouseEvent(type, { bubbles: true });
      for (const [key, value] of Object.entries({ pointerId: 9, pointerType, ...extra })) {
        Object.defineProperty(event, key, { value });
      }

      paper.dispatchEvent(event);
      flush();
    };
    send('pointerdown', { ...samples[0] });
    send('pointermove', { ...samples.at(-1), getCoalescedEvents: () => samples.slice(1) });
    send('pointerup', { timeStamp: 1000, pressure: 0 });
  };
  stroke(() => 1, 'touch');
  expect([meter(), bars()]).toEqual([0, 0]);
  expect(pane.querySelector('[aria-label="Pen only"]')).not.toBeNull();
  stroke((t) => 0.4 + 0.3 * t);
  expect(meter()).toBeGreaterThan(200);
  expect(bars()).toBeGreaterThan(0);
  expect(pane.querySelector('[aria-label="Pen only"]')).toBeNull();
  for (const [count, pressure] of [
    [4, (t: number) => 0.4 + 0.3 * t],
    [2, (t: number) => 0.75 + 0.1 * t],
    [2, (t: number) => 0.08 + 0.04 * t]
  ] as const) {
    for (let index = 0; index < count; index++) {
      stroke(pressure);
    }

    pane.querySelector<HTMLButtonElement>('button[aria-label="Next"], button[aria-label="Finish"]')!.click();
    flush();
  }

  // The fitted curve is the pen's at once, shown on the page's graph and on the board's.
  expect(pane.querySelector('[data-pen-measure]')).toBeNull();
  expect(calibration.curve().points).toHaveLength(5);
  expect(calibration.curve().points[0]!.x).toBeGreaterThan(0.07);
  expect(pane.querySelectorAll('svg[aria-label="Pressure curve"] [data-point]')).toHaveLength(5);
  click('Cancel');
  expect(calibration.curve()).toEqual(opened);

  // Done keeps a measured curve.
  document.querySelector<HTMLButtonElement>('[data-panel] [aria-label="Measure pen pressure"]')!.click();
  flush();
  const again = document.querySelector<HTMLDialogElement>('dialog[aria-label="Brush studio"]')!;
  again.querySelector('[aria-label="Drawing pad"] > div')!.append(paper);
  for (const [count, pressure] of [
    [5, (t: number) => 0.4 + 0.3 * t],
    [2, (t: number) => 0.75 + 0.1 * t],
    [2, (t: number) => 0.08 + 0.04 * t]
  ] as const) {
    for (let index = 0; index < count; index++) {
      stroke(pressure);
    }

    again.querySelector<HTMLButtonElement>('button[aria-label="Next"], button[aria-label="Finish"]')!.click();
    flush();
  }
  const measured = calibration.curve();
  expect(measured.points).toHaveLength(5);
  click('Done');
  expect(calibration.curve()).toEqual(measured);
});

it("Escape in a studio row's keypad closes the keypad and keeps the studio open", () => {
  storeParts(['action:brush-editor']);
  mount();
  const dialog = openStudio();
  const chip = dialog.querySelector<HTMLElement>('[data-part-kind="value:brush:flow"] [data-value-chip]')!;
  pointer(chip, 'pointerdown', 0, 0);
  pointer(chip, 'pointerup', 0, 0);
  const keypad = dialog.querySelector<HTMLElement>('[popover][role="dialog"]');
  expect(keypad).not.toBeNull();
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  keypad!.dispatchEvent(escape);
  flush();
  expect(escape.defaultPrevented).toBe(true);
  expect(dialog.querySelector('[popover][role="dialog"]')).toBeNull();
  expect(document.querySelector('dialog[aria-label="Brush studio"]')).toBe(dialog);
});

it("Enter on a studio row's grip puts the part on the board without dragging", () => {
  storeParts(['action:brush-editor']);
  mount(28);
  const dialog = openStudio();
  const grip = dialog.querySelector<HTMLElement>('[aria-label="Put Flow on the board"]')!;
  grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  flush();
  const placed = document.querySelector<HTMLElement>('[data-panel] [data-part-kind="value:brush:flow"]');
  expect(placed).not.toBeNull();
  expect(placed!.closest<HTMLElement>('[data-part]')!.style.width).toBe('156px');
  expect(placed!.closest('[data-panel]')!.getAttribute('data-panel')).not.toBe('test-panel');
  expect(dialog.querySelector('[aria-label="Put Flow on the board (already on the board)"]')).not.toBeNull();
  expect(document.querySelector('dialog[aria-label="Brush studio"]')).toBe(dialog);
});

it("marks the chosen category on the sidebar's sliding pill, with no sidebar style to choose", () => {
  storeParts(['action:brush-editor']);
  localStorage.setItem('paint.brushStudio.sidebar', 'joined');
  mount();
  const dialog = openStudio();
  expect(dialog.querySelector('[aria-label="Sidebar style (trial)"]')).toBeNull();
  expect(dialog.querySelector('[data-sidebar]')).toBeNull();
  category(dialog, 'Brush tip');
  const chosen = [...dialog.querySelectorAll<HTMLElement>('nav button[aria-current="page"]')];
  expect(chosen.map((row) => row.dataset.item)).toEqual(['brush-tip']);
  // The pill lies in the list itself, ahead of its rows; no joined shape is drawn.
  expect(dialog.querySelector('nav > span[aria-hidden="true"]:first-child')).not.toBeNull();
  expect(dialog.querySelector('[data-join]')).toBeNull();
});

it('opens Options from its part and from the File menu, and closes it with Done, Escape and the back gesture', () => {
  storeParts(['action:options', 'action:file']);
  mount();
  expect(optionsSheet()).toBeNull();

  const fromPart = openOptions();
  expect(fromPart.querySelector('nav[aria-label="Parts and options"]')).not.toBeNull();
  expect(fromPart.querySelector('section[data-section="interface"]')).not.toBeNull();
  click('Done');
  expect(optionsSheet()).toBeNull();

  document.querySelector<HTMLButtonElement>('[data-part-kind="action:file"] button')!.click();
  flush();
  const entry = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.textContent === 'Options'
  )!;
  entry.click();
  flush();
  // The menu closes as the sheet opens.
  expect(document.querySelector('[role="menu"]')).toBeNull();
  // The browser's cancel, which Escape inside the modal sheet sends.
  optionsSheet()!.dispatchEvent(new Event('cancel', { cancelable: true }));
  flush();
  expect(optionsSheet()).toBeNull();

  // The page's Escape, the same handler the Android back gesture runs.
  openOptions();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  flush();
  expect(optionsSheet()).toBeNull();
  expect(button('Edit')).toBeUndefined();
  expect(document.querySelector('[aria-label="Edit layout"]')).toBeNull();
});

it('closes the ABR viewer with Back instead of opening the catalog over it', () => {
  storeParts(['action:undo']);
  mount();
  wiring.services!.operators.dispatch('studio.openAbrViewer');
  flush();
  const viewer = document.querySelector<HTMLDialogElement>('dialog[aria-label="ABR brush editor"]')!;
  expect(viewer.open).toBe(true);

  // A press arms the page's back guard; the browser's Back then lands on it as `popstate`.
  window.dispatchEvent(new Event('pointerdown'));
  window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
  flush();

  expect(viewer.open).toBe(false);
  expect(optionsSheet()).toBeNull();
});

it('closes the topmost modal first on Escape: the studio opened over the catalog, then the catalog', () => {
  storeParts(['action:options', 'action:brush-editor']);
  mount();
  const catalog = openOptions();
  expect(catalog.open).toBe(true);
  wiring.services!.operators.dispatch('studio.openBrushEditor');
  flush();
  const studio = document.querySelector<HTMLDialogElement>('dialog[aria-label="Brush studio"]')!;
  expect(studio.open).toBe(true);

  pressShortcut('Escape');
  expect(document.querySelector('dialog[aria-label="Brush studio"]')).toBeNull();
  expect(optionsSheet()).toBe(catalog);

  pressShortcut('Escape');
  expect(optionsSheet()).toBeNull();
});

it('builds a UI event on one sent earlier in the same task: an Escape right after an open closes it', () => {
  storeParts(['action:brush-editor']);
  mount();
  wiring.services!.operators.dispatch('studio.openBrushEditor');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  flush();

  expect(document.querySelector('dialog[aria-label="Brush studio"]')).toBeNull();
  expect(optionsSheet()).toBeNull();
});

it("lays the grid out anew at once as Options' grid size changes, and keeps the size on the device", () => {
  storeParts(['action:options']);
  mount();
  expect(editorStyle('--lego-cell')).toBe(`${defaultCell}px`);
  const sheet = openOptions();
  const setting = sheet.querySelector<HTMLElement>('[data-part-kind="value:grid-size"]')!;
  expect(setting.textContent).toContain(`${defaultCell}px`);
  // The sample of real parts lies in the section.
  const sample = sheet.querySelector<HTMLElement>('[data-grid-sample]')!;
  expect(sample.querySelectorAll('[data-part-kind]')).toHaveLength(7);
  const sampleWidth = () =>
    (sample.querySelector('[data-part-kind="value:size"]')!.parentElement as HTMLElement).style.width;
  expect(sampleWidth()).toBe(`${createGrid(() => defaultCell).length(4)}px`);

  typeValue(setting, '40');
  expect(editorStyle('--lego-cell')).toBe('40px');
  expect(editorStyle('--lego-radius')).toBe(`${(18 * 40) / 44}px`);
  expect(setting.textContent).toContain('40px');
  expect(sampleWidth()).toBe(`${4 * 44 - 4}px`);
  expect(JSON.parse(localStorage.getItem(optionsStorageName)!)).toEqual({ cell: 40 });

  // Out of range or between steps, a typed size settles within the range on a whole step.
  typeValue(setting, '99');
  expect(editorStyle('--lego-cell')).toBe('52px');

  dispose?.();
  dispose = undefined;
  flush();
  document.body.replaceChildren();
  mount();
  expect(editorStyle('--lego-cell')).toBe('52px');
});

it.each([
  { stored: { [optionsStorageName]: '{"cell":36}' }, cell: '36px', kept: '{"cell":36}' },
  {
    stored: { [tileLookTrialStorageName]: '{"radius":18,"squircle":true,"cellSize":28}' },
    cell: '28px',
    kept: '{"cell":28}'
  },
  { stored: { [tileLookTrialStorageName]: '{"radius":18,"squircle":true}' }, cell: `${defaultCell}px`, kept: '{}' },
  { stored: { [optionsStorageName]: '{not json' }, cell: `${defaultCell}px`, kept: '{not json' },
  { stored: { [optionsStorageName]: '{"cell":"big"}' }, cell: `${defaultCell}px`, kept: '{"cell":"big"}' },
  {
    stored: { [optionsStorageName]: '{"cell":30}', [tileLookTrialStorageName]: '{"cellSize":44}' },
    cell: '30px',
    kept: '{"cell":30}'
  }
])('starts at the stored grid size: $stored', ({ stored, cell, kept }) => {
  for (const [key, value] of Object.entries(stored)) {
    localStorage.setItem(key, value);
  }

  mount();
  expect(editorStyle('--lego-cell')).toBe(cell);
  expect(localStorage.getItem(optionsStorageName)).toBe(kept);
  // A trial's size is carried over once: its entry goes; once the options are stored, it is not read at all.
  expect(localStorage.getItem(tileLookTrialStorageName)).toBe(
    optionsStorageName in stored ? (stored[tileLookTrialStorageName] ?? null) : null
  );
});

it('starts at the host cell, or the default, when storage refuses every read and write', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new DOMException('Denied', 'SecurityError');
  });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Denied', 'SecurityError');
  });
  dispose = render(() => <LegoStudio cellSize={38} />, document.body);
  flush();
  expect(editorStyle('--lego-cell')).toBe('38px');
  dispose();
  dispose = undefined;
  flush();
  document.body.replaceChildren();
  mount();
  expect(editorStyle('--lego-cell')).toBe(`${defaultCell}px`);
});

it("lets the user's stored grid size win over the host's cell", () => {
  localStorage.setItem(optionsStorageName, '{"cell":44}');
  dispose = render(() => <LegoStudio cellSize={38} />, document.body);
  flush();
  expect(editorStyle('--lego-cell')).toBe('44px');
});

it("makes the unified dialog's sections two screens on narrow views, opening under a way back", () => {
  storeParts(['action:options']);
  mount();
  const sheet = openOptions();
  const list = sheet.querySelector<HTMLElement>('nav[aria-label="Parts and options"]')!;
  const split = list.parentElement!.parentElement!;
  expect(split.dataset.view).toBe('list');
  expect([...list.querySelectorAll('h3')].map((heading) => heading.textContent)).toEqual(['Settings', 'Parts']);
  expect(list.querySelector('[aria-current="page"]')!.getAttribute('data-item')).toBe('interface');

  list.querySelector<HTMLButtonElement>('[data-item="interface"]')!.click();
  flush();
  expect(split.dataset.view).toBe('detail');
  const back = [...sheet.querySelectorAll('button')].find((element) => element.textContent === 'Sections')!;
  expect(back.parentElement!.textContent).toBe('SectionsInterface');
  back.click();
  flush();
  expect(split.dataset.view).toBe('list');
});

it('leaves nothing of the tile look trial but the one-time carry-over of its cell size', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = path.resolve(here, '../..');
  const files = readdirSync(source, { recursive: true, encoding: 'utf8' }).filter(
    (name) => /\.(css|tsx?)$/.test(name) && !name.includes('.test.')
  );
  const mentions = files.filter((name) =>
    /tile-look|tileLook|TileLook|squircleLook/.test(readFileSync(path.join(source, name), 'utf8'))
  );
  // Only migration names the legacy key, and only options consumes the migrated trial data.
  expect(mentions.sort()).toEqual([
    path.join('shared', 'settings', 'settingsStore.ts'),
    path.join('variants', 'lego', 'options.ts')
  ]);
  const settings = readFileSync(path.join(source, mentions[0]!), 'utf8');
  expect(settings.match(/paint\.lego\.tile-look/g)).toHaveLength(1);
});

/** The unified Parts & Options dialog, if open. */
function optionsSheet() {
  return document.querySelector<HTMLDialogElement>('dialog[aria-label="Parts and Options"]');
}

/** Opens Options through its part on the board and returns its dialog. */
function openOptions() {
  document.querySelector<HTMLButtonElement>('[data-part-kind="action:options"] button')!.click();
  flush();
  const sheet = optionsSheet();
  expect(sheet).not.toBeNull();
  return sheet!;
}

/** The editor's inline custom property `name`. */
function editorStyle(name: string) {
  return document.querySelector<HTMLElement>('[style*="--lego-cell"]')!.style.getPropertyValue(name);
}

/** Types `digits` on the keypad of `part`'s value chip, then OK. */
function typeValue(part: HTMLElement, digits: string) {
  const chip = part.querySelector<HTMLElement>('[data-value-chip]')!;
  pointer(chip, 'pointerdown', 0, 0);
  pointer(chip, 'pointerup', 0, 0);
  const keypad = document.querySelector<HTMLElement>('[popover][role="dialog"]')!;
  for (const key of [...digits, 'Enter']) {
    keypad.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    flush();
  }
}

/** Chooses the category named `name` in the studio's sidebar. */
function category(dialog: HTMLElement, name: string) {
  [...dialog.querySelectorAll<HTMLElement>('nav button')]
    .find((element) => element.textContent?.includes(name))!
    .click();
  flush();
}

/** Makes the brush `size` px through the open studio's document, as its Size row does, and waits for the edit. */
async function studioSize(size: number) {
  const editor = wiring.session!.commands.brushStudio;
  expect(await editor.update(getBrushSetting('size')!.write(editor.view()!, size as never))).toBe(true);
  flush();
}

/** Presses the studio header's "Save as new". */
function saveAsNew(dialog: HTMLElement) {
  dialog.querySelector<HTMLButtonElement>('[aria-label="Save as new brush"]')!.click();
  flush();
}

/** The field naming a new brush in the studio's header, while it asks. */
function nameField(dialog: HTMLElement) {
  return dialog.querySelector<HTMLInputElement>('input[aria-label="New brush name"]');
}

/** The sidebar entry of the pen's page in the studio's "Pen" group. */
function penEntry(dialog: HTMLElement) {
  const entry = [...dialog.querySelectorAll<HTMLElement>('nav button')].find(
    (element) => element.querySelector('span span')?.textContent === 'Pressure'
  );
  expect(entry).toBeDefined();
  return entry!;
}

/** How many bars the pressure curves in `scope` draw: their histogram paths' rectangles, one per non-empty bin. */
function histogramBars(scope: Element) {
  return [...scope.querySelectorAll('svg[aria-label="Pressure curve"] path[class*="bar"]')].reduce(
    (count, path) => count + (path.getAttribute('d')?.match(/M/g)?.length ?? 0),
    0
  );
}

/**
 * A pen event on a pressure curve's graph at raw pressure `raw` and output `value`, the graph laid out at its own
 * 480 × 260 units, as an unmeasured graph is drawn.
 */
function graphPointer(graph: Element, type: string, raw: number, value: number) {
  (graph as SVGSVGElement).getBoundingClientRect = () => ({ left: 0, top: 0, width: 480, height: 260 }) as DOMRect;
  (graph as SVGSVGElement).setPointerCapture = () => undefined;
  const event = new MouseEvent(type, { clientX: 28 + raw * 424, clientY: 232 - value * 204, bubbles: true, button: 0 });
  Object.defineProperties(event, { pointerId: { value: 3 }, pointerType: { value: 'pen' }, pressure: { value: 0.5 } });
  graph.dispatchEvent(event);
  flush();
}

/** Opens the brush studio through the "Brush settings" part on the board and returns its dialog. */
function openStudio() {
  document.querySelector<HTMLButtonElement>('[data-part-kind="action:brush-editor"] button')!.click();
  flush();
  const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="Brush studio"]');
  expect(dialog).not.toBeNull();
  return dialog!;
}

/** Writes a small, known board without using the live session or the app's stored drawing. */
function storeParts(kinds: string[]) {
  localStorage.setItem(
    boardStorageName,
    JSON.stringify({
      version: 2,
      board: {
        panels: [
          {
            id: 'test-panel',
            at: { x: 12, y: 12 },
            parts: kinds.map((kind, index) => ({
              id: `test-${index}`,
              kind,
              cell: { column: index * 2, row: 0 },
              span: { columns: 2, rows: 1 }
            }))
          }
        ]
      }
    })
  );
}

function pointer(target: EventTarget, type: string, x: number, y: number) {
  const event = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true });
  Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'pen' } });
  target.dispatchEvent(event);
  flush();
}

/** Mounts the actual variant, including its storage callbacks, session and notices. */
function mount(cellSize?: number) {
  dispose = render(() => <LegoStudio cellSize={cellSize} />, document.body);
  flush();
}

/** Finishes the engine handshake while leaving later requests pending until a test replies. */
async function readyEngine() {
  wiring.handlers!.message({ type: 'ready' });
  await vi.waitFor(() => {
    flush();
    expect(wiring.session!.document.ready()).toBe(true);
  });
}

/** Sends a key through the editor's window listener and flushes its reactive writes. */
function pressShortcut(key: string, options?: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { key, cancelable: true, ...options });
  window.dispatchEvent(event);
  flush();
  return event;
}

/** Settles Escape's stroke cancellation when the mocked engine has no active stroke. */
function replyToEscape() {
  const command = wiring.posted.findLast((entry) => entry.type === 'operation' && entry.operation.id === 'stroke.cancel');
  if (command?.type !== 'operation') {
    throw new Error('Expected a correlated stroke cancel request');
  }

  wiring.handlers!.message({
    type: 'operated', requestId: command.requestId,
    result: { ok: true, value: { status: 'noop', reason: 'There is no stroke to cancel.' } }
  });
}

function button(text: string) {
  return [...document.querySelectorAll('button')].find((element) => element.textContent?.trim() === text);
}

function click(text: string) {
  const element = button(text);
  expect(element).toBeDefined();
  element!.click();
  flush();
}

/** Enters layout edit mode through the studio's editLayout capability. */
function enterEdit() {
  wiring.services!.operators.dispatch('studio.editLayout');
  flush();
}

/** Opens the unified Parts & Options dialog through the floating Edit bar's Parts button. */
function openParts() {
  const parts = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Edit layout"] button')].find((el) =>
    el.textContent?.includes('Parts')
  );
  expect(parts).toBeDefined();
  parts!.click();
  flush();
  const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="Parts and Options"]');
  expect(dialog).not.toBeNull();
  return dialog!;
}

it('hides any permanent Edit button in live mode, enters Edit via File menu or Options, and not by holding a panel', () => {
  vi.useFakeTimers();
  try {
    storeParts(['action:file', 'action:options', 'action:undo']);
    mount();

    // No permanent Edit button in the corner controls in live mode.
    expect(button('Edit')).toBeUndefined();
    expect(document.querySelector('[aria-label="Edit layout"]')).toBeNull();

    // 1) Enter via File → Edit layout.
    document.querySelector<HTMLButtonElement>('[data-part-kind="action:file"] button')!.click();
    flush();
    const fileItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (item) => item.textContent === 'Edit layout'
    )!;
    fileItem.click();
    flush();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.querySelector('[aria-label="Edit layout"]')).not.toBeNull();
    // Canvas stays 1:1 with no card scaling.
    expect(document.querySelector('[class*="carded"]')).toBeNull();
    click('Done');
    expect(document.querySelector('[aria-label="Edit layout"]')).toBeNull();

    // 2) Enter via Options → Interface → Edit layout.
    const sheet = openOptions();
    const optionsButton = [...sheet.querySelectorAll<HTMLButtonElement>('button')].find(
      (el) => el.textContent?.trim() === 'Edit layout'
    )!;
    optionsButton.click();
    flush();
    expect(optionsSheet()).toBeNull();
    expect(document.querySelector('[aria-label="Edit layout"]')).not.toBeNull();
    click('Done');

    // 3) Holding still on a LEGO panel/part, however long, does not enter Edit.
    const undoPart = document.querySelector<HTMLElement>('[data-part="test-2"]')!;
    pointer(undoPart, 'pointerdown', 20, 20);
    vi.advanceTimersByTime(1500);
    flush();
    expect(document.querySelector('[aria-label="Edit layout"]')).toBeNull();
    pointer(window, 'pointerup', 20, 20);
    flush();
    expect(document.querySelector('[aria-label="Edit layout"]')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('places the floating Edit bar on a freeSpot clear of panels and lets its grip move it anywhere', () => {
  localStorage.setItem(
    boardStorageName,
    JSON.stringify({
      version: 5,
      board: {
        panels: [
          {
            id: 'top-left',
            at: { x: 0, y: 0 },
            parts: [{ id: 'p0', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 4, rows: 3 } }]
          }
        ]
      }
    })
  );
  mount();
  enterEdit();

  const panel = document.querySelector<HTMLElement>('[data-panel="top-left"]')!;
  const bar = document.querySelector<HTMLElement>('[aria-label="Edit layout"]')!;
  const panelRect = {
    left: parseFloat(panel.style.left),
    top: parseFloat(panel.style.top),
    width: parseFloat(panel.style.width),
    height: parseFloat(panel.style.height)
  };
  const barLeft = parseFloat(bar.style.left);
  const barTop = parseFloat(bar.style.top);
  // Placed via freeSpot so it does not overlap the top-left panel.
  const separated =
    barLeft + 210 <= panelRect.left ||
    panelRect.left + panelRect.width <= barLeft ||
    barTop + 56 <= panelRect.top ||
    panelRect.top + panelRect.height <= barTop;
  expect(separated).toBe(true);

  // Dragging by the grip moves the Edit bar freely.
  const grip = bar.querySelector<HTMLButtonElement>('[aria-label="Move edit bar"]')!;
  pointer(grip, 'pointerdown', 100, 100);
  pointer(window, 'pointermove', 260, 220);
  pointer(window, 'pointerup', 260, 220);
  expect(parseFloat(bar.style.left)).toBe(barLeft + 160);
  expect(parseFloat(bar.style.top)).toBe(barTop + 120);
});

it('opens the Sidebar Parts catalog, moves away on drag, places onto the 1:1 board, and supports top discard capsule', () => {
  storeParts(['action:undo']);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.getAttribute('role') === 'status' && this.textContent?.includes('Drop to')) {
      return new DOMRect(400, 14, 220, 44);
    }

    return new DOMRect(0, 0, 1024, 768);
  });
  mount();
  enterEdit();

  const dialog = openParts();
  // Floating Edit bar hides while Parts catalog is open.
  expect(document.querySelector('[aria-label="Edit layout"]')).toBeNull();
  // Existing board part shows On board badge.
  expect(dialog.querySelector('[title="Undo"]')!.closest('[data-on-board]')?.textContent).toContain('On board');

  // Dragging a new part from Parts hides the dialog with data-away and closes it on board drop.
  const redoTile = dialog.querySelector<HTMLElement>('[title="Redo"]')!;
  pointer(redoTile, 'pointerdown', 120, 220);
  expect(dialog.hasAttribute('data-away')).toBe(false);
  pointer(window, 'pointermove', 500, 420);
  expect(dialog.hasAttribute('data-away')).toBe(true);
  expect(document.body.textContent).toContain('Drop to cancel');
  pointer(window, 'pointerup', 500, 420);

  expect(document.querySelector('dialog[aria-label="Parts and Options"]')).toBeNull();
  expect(document.querySelector('[data-panel] [data-part-kind="action:redo"]')).not.toBeNull();
  expect(document.querySelector('[aria-label="Edit layout"]')).not.toBeNull();

  // Dragging a new part onto the top discard capsule cancels placement and returns the catalog.
  const reopened = openParts();
  const eraserTile = reopened.querySelector<HTMLElement>('[title="Eraser"]')!;
  pointer(eraserTile, 'pointerdown', 120, 220);
  pointer(window, 'pointermove', 480, 28);
  expect(reopened.hasAttribute('data-away')).toBe(true);
  pointer(window, 'pointerup', 480, 28);
  expect(document.querySelector('dialog[aria-label="Parts and Options"]')).toBe(reopened);
  expect(reopened.hasAttribute('data-away')).toBe(false);
  expect(document.querySelector('[data-panel] [data-part-kind="action:eraser"]')).toBeNull();

  // Escape closes the catalog first, then exits Edit mode on the next Escape.
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  flush();
  expect(document.querySelector('dialog[aria-label="Parts and Options"]')).toBeNull();
  expect(document.querySelector('[aria-label="Edit layout"]')).not.toBeNull();

  // Dragging an existing board part onto the top red "Drop to put away" capsule removes it from the board.
  const placedRedo = document
    .querySelector<HTMLElement>('[data-panel] [data-part-kind="action:redo"]')!
    .closest<HTMLElement>('[data-part]')!;
  pointer(placedRedo, 'pointerdown', 500, 420);
  pointer(window, 'pointermove', 480, 28);
  expect(document.body.textContent).toContain('Drop to put away');
  pointer(window, 'pointerup', 480, 28);
  expect(document.querySelector('[data-panel] [data-part-kind="action:redo"]')).toBeNull();

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  flush();
  expect(document.querySelector('[aria-label="Edit layout"]')).toBeNull();
});

it('drags parts out of the unified Options dialog in Live mode at their defaultSpan with matching looks', () => {
  storeParts(['action:options']);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.getAttribute('role') === 'status' && this.textContent?.includes('Drop to')) {
      return new DOMRect(400, 14, 220, 44);
    }

    return new DOMRect(0, 0, 1024, 768);
  });
  mount(28);

  // Verify defaultSpan registry coverage across families.
  expect(partDefaultSpan('value:size')).toEqual({ columns: 4, rows: 1 });
  expect(partDefaultSpan('preset:builtin:soft-round')).toEqual({ columns: 3, rows: 2 });
  expect(partDefaultSpan('color:wheel')).toEqual({ columns: 5, rows: 5 });
  expect(partDefaultSpan('color:swatch')).toEqual({ columns: 2, rows: 2 });
  expect(partDefaultSpan('color:pair')).toEqual({ columns: 2, rows: 1 });
  expect(partDefaultSpan('color:hex')).toEqual({ columns: 3, rows: 1 });
  expect(partDefaultSpan('color:history')).toEqual({ columns: 4, rows: 1 });
  expect(partDefaultSpan('color:palette')).toEqual({ columns: 4, rows: 2 });
  expect(partDefaultSpan('color:harmony')).toEqual({ columns: 4, rows: 1 });
  expect(partDefaultSpan('color:mask')).toEqual({ columns: 4, rows: 1 });
  expect(partDefaultSpan('layers:list')).toEqual({ columns: 4, rows: 5 });
  expect(partDefaultSpan('layers:name')).toEqual({ columns: 4, rows: 1 });
  expect(partDefaultSpan('layers:blend')).toEqual({ columns: 3, rows: 1 });
  expect(partDefaultSpan('layers:smooth-color')).toEqual({ columns: 3, rows: 1 });
  expect(partDefaultSpan('layer:add')).toEqual({ columns: 1, rows: 1 });
  expect(partDefaultSpan('action:brush-editor')).toEqual({ columns: 3, rows: 1 });
  expect(partDefaultSpan('action:brushes')).toEqual({ columns: 3, rows: 1 });
  expect(partDefaultSpan('action:eraser')).toEqual({ columns: 3, rows: 1 });
  expect(partDefaultSpan('action:local-undo')).toEqual({ columns: 3, rows: 1 });
  expect(partDefaultSpan('action:file')).toEqual({ columns: 2, rows: 1 });
  expect(partDefaultSpan('value:pen-pressure-curve')).toEqual({ columns: 5, rows: 4 });
  expect(partDefaultSpan('action:undo')).toEqual({ columns: 1, rows: 1 });

  // Open Options in Live mode (not Edit mode), switch to Values, and drag Size out onto the 1:1 board.
  const dialog = openOptions();
  expect(dialog.querySelector('section[data-section="interface"]')).not.toBeNull();
  dialog.querySelector<HTMLButtonElement>('nav[aria-label="Parts and options"] [data-item="Values"]')!.click();
  flush();

  const sizeTile = dialog.querySelector<HTMLElement>('[title="Size"]')!;
  expect(sizeTile.dataset.span).toBe('4x1');
  // Preview renders Size as a slider (with aria-orientation="horizontal"), not a 1×1 knob.
  expect(sizeTile.querySelector('[role="slider"]')?.getAttribute('aria-orientation')).toBe('horizontal');

  pointer(sizeTile, 'pointerdown', 120, 220);
  expect(dialog.hasAttribute('data-away')).toBe(false);
  pointer(window, 'pointermove', 520, 420);
  expect(dialog.hasAttribute('data-away')).toBe(true);
  pointer(window, 'pointerup', 520, 420);

  // Dialog closes, stays in Live mode, and Size lands on the 1:1 board at 4×1 (124px × 28px at 28px cell).
  expect(optionsSheet()).toBeNull();
  expect(document.querySelector('[aria-label="Edit layout"]')).toBeNull();
  const landed = document.querySelector<HTMLElement>('[data-panel] [data-part-kind="value:size"]')!;
  expect(landed).not.toBeNull();
  const partEl = landed.closest<HTMLElement>('[data-part]')!;
  expect(partEl.style.width).toBe('124px');
  expect(partEl.style.height).toBe('28px');
});

it('relays a host cell change to mounted parts, captions and corners while keeping the stored board', () => {
  storeParts(['action:brush-editor']);
  const saved = JSON.parse(localStorage.getItem(boardStorageName)!);
  saved.board.panels[0].parts[0].span = { columns: 3, rows: 1 };
  localStorage.setItem(boardStorageName, JSON.stringify(saved));
  const [cell, setCell] = createSignal(44);
  dispose = render(() => <LegoStudio cellSize={cell()} />, document.body);
  flush();
  const tile = document.querySelector<HTMLElement>('[data-part="test-0"]')!;
  const editor = tile.closest<HTMLElement>('[style*="--lego-cell"]')!;
  const board = localStorage.getItem(boardStorageName);
  expect(tile.style.width).toBe('140px');
  expect(tile.textContent).toBe('Brush settings');
  // Narrower, the name gives way to the short one where only that fits, then to the icon alone.
  setCell(32);
  flush();
  expect(document.querySelector('[data-part="test-0"]')).toBe(tile);
  expect(tile.style.width).toBe('104px');
  expect(tile.textContent).toBe('Settings');
  expect(parseFloat(editor.style.getPropertyValue('--lego-radius'))).toBeCloseTo((18 * 32) / 44);
  setCell(20);
  flush();
  expect(tile.style.width).toBe('68px');
  expect(tile.textContent).toBe('');
  expect(localStorage.getItem(boardStorageName)).toBe(board);
});

it('starts at the default cell size, with the plate radius the same share of the cell', () => {
  storeParts(['action:undo']);
  mount();
  const tile = document.querySelector<HTMLElement>('[data-part="test-0"]')!;
  const editor = tile.closest<HTMLElement>('[style*="--lego-cell"]')!;
  expect(editor.style.getPropertyValue('--lego-cell')).toBe(`${defaultCell}px`);
  expect(tile.style.width).toBe(`${createGrid(() => defaultCell).length(2)}px`);
  expect(parseFloat(editor.style.getPropertyValue('--lego-radius'))).toBeCloseTo((18 * defaultCell) / 44);
});

it('composes the default board at 28 px with every caption the 44 px board showed, in less room', () => {
  localStorage.setItem(boardStorageName, JSON.stringify({ version: 5, board: boardAt44 }));
  dispose = render(() => <LegoStudio cellSize={44} />, document.body);
  flush();
  const before = boardText();
  const roomBefore = plateArea();
  dispose();
  localStorage.clear();
  document.body.replaceChildren();

  // The default board is the Custom workspace's; a new user would start in a built-in one.
  localStorage.setItem(choiceStorageName, JSON.stringify({ version: 1, active: 'custom' }));
  mount(28);
  const after = boardText();
  for (const [id, text] of before) {
    if (after.has(id)) {
      expect(after.get(id), id).toContain(text);
    }
  }

  expect(after.has('layers-strip')).toBe(true);

  // At 44 px the names showed; the parts that carry them did not shrink to icons.
  expect([...before.values()].join(' ')).toContain('Brush settings');
  expect(plateArea()).toBeLessThan(roomBefore * 0.65);
});

it('opens a board stored before the 28 px cells as it was stored, with no part missing, broken or overlapping', () => {
  const stored = JSON.stringify({ version: 5, board: boardAt44 });
  localStorage.setItem(boardStorageName, stored);
  mount(28);
  expect(document.querySelector('[aria-label^="Missing part"], [aria-label^="Broken part"]')).toBeNull();
  expect(localStorage.getItem(boardStorageName)).toBe(stored);
  for (const panel of document.querySelectorAll<HTMLElement>('[data-panel]')) {
    const rects = [...panel.querySelectorAll<HTMLElement>('[data-part]')].map((part) => {
      const [left, top, width, height] = ['left', 'top', 'width', 'height'].map((side) =>
        parseFloat(part.style.getPropertyValue(side))
      );
      return { left: left!, top: top!, right: left! + width!, bottom: top! + height! };
    });
    for (const [index, a] of rects.entries()) {
      expect(a.right).toBeLessThanOrEqual(parseFloat(panel.style.width));
      for (const b of rects.slice(index + 1)) {
        expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top).toBe(true);
      }
    }
  }

  // Where the text fits, the captions are back: three cells of 28 px name the eraser and shorten Brush settings.
  const text = boardText();
  expect(text.get('eraser')).toBe('Eraser');
  expect(text.get('brush-editor')).toBe('Settings');
  expect(text.get('brightness')).toMatch(/^B\d+%$/);
});

it('does not trigger board Edit Mode when holding still on a layer tile inside layers:strip', async () => {
  vi.useFakeTimers();
  try {
    storeParts(['layers:strip']);
    mount();
    wiring.handlers!.message({ type: 'ready' });
    await vi.waitFor(() => {
      flush();
      expect(wiring.services!.document.ready()).toBe(true);
    });

    const layerTile = document.querySelector<HTMLElement>('[data-layer-tile]')!;
    expect(layerTile).not.toBeNull();

    const down = new MouseEvent('pointerdown', {
      clientX: 20,
      clientY: 20,
      button: 0,
      bubbles: true,
      cancelable: true
    });
    Object.defineProperties(down, { pointerId: { value: 7 }, pointerType: { value: 'touch' } });
    layerTile.dispatchEvent(down);
    flush();

    // After 220ms touch hold without movement, tile arms visually (`data-armed`) without entering board Edit Mode.
    vi.advanceTimersByTime(240);
    flush();
    expect(layerTile.hasAttribute('data-armed')).toBe(true);
    expect(layerTile.hasAttribute('data-dragging')).toBe(false);

    // Holding past 480ms opens Layer Properties directly instead of triggering board Edit Mode.
    vi.advanceTimersByTime(300);
    flush();
    expect(document.querySelector('[aria-label="Edit layout"]')).toBeNull();
    expect(document.querySelector('[role="dialog"][aria-label="Layer properties: Layer 1"]')).not.toBeNull();

    const up = new MouseEvent('pointerup', { clientX: 20, clientY: 20, button: 0, bubbles: true, cancelable: true });
    Object.defineProperties(up, { pointerId: { value: 7 }, pointerType: { value: 'touch' } });
    window.dispatchEvent(up);
    flush();
  } finally {
    vi.useRealTimers();
  }
});

it('carries a tall single-part panel past another panel without exploding it, docks at screen edge, and merges only after 550ms dwell', () => {
  vi.useFakeTimers();
  try {
    const initialBoard = {
      panels: [
        {
          id: 'tall-layers',
          at: { x: 0.08, y: 0.05 },
          parts: [{ id: 'strip', kind: 'layers:strip', cell: { column: 0, row: 0 }, span: { columns: 3, rows: 32 } }]
        },
        {
          id: 'target-tools',
          at: { x: 0.45, y: 0.35 },
          parts: [{ id: 'undo', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 4, rows: 2 } }]
        }
      ]
    };
    localStorage.setItem(boardStorageName, JSON.stringify({ version: 5, board: initialBoard }));
    mount(28);
    enterEdit();

    const stripPart = document.querySelector<HTMLElement>('[data-part="strip"]')!;
    const targetPanelBefore = document.querySelector<HTMLElement>('[data-panel="target-tools"]')!;
    const widthBefore = parseFloat(targetPanelBefore.style.width);
    const heightBefore = parseFloat(targetPanelBefore.style.height);

    // 1) Sweep the tall 3×32 strip straight across target-tools (around 490, 290) to the right edge (1010, 290).
    pointer(stripPart, 'pointerdown', 100, 100);
    pointer(window, 'pointermove', 490, 290);
    // Target is highlighted for dwell, NOT exploded.
    expect(document.querySelector('[data-panel="target-tools"]')?.hasAttribute('data-join-target')).toBe(true);
    expect(parseFloat(document.querySelector<HTMLElement>('[data-panel="target-tools"]')!.style.width)).toBe(
      widthBefore
    );
    expect(parseFloat(document.querySelector<HTMLElement>('[data-panel="target-tools"]')!.style.height)).toBe(
      heightBefore
    );

    // Continue right edge without dwelling -> docks cleanly at right edge; target-tools untouched!
    pointer(window, 'pointermove', 1000, 290);
    expect(document.querySelector('[data-panel="tall-layers"]')?.getAttribute('data-dock')).toBe('right');
    pointer(window, 'pointerup', 1000, 290);

    const savedAfterDock = JSON.parse(localStorage.getItem(boardStorageName)!).board;
    expect(savedAfterDock.panels).toHaveLength(2);
    expect(savedAfterDock.panels.find((p: { id: string }) => p.id === 'tall-layers').dock).toBe('right');
    expect(savedAfterDock.panels.find((p: { id: string }) => p.id === 'target-tools').parts).toHaveLength(1);

    // 2) Undock via SelectionBar Undock button -> returns original span and undocked state.
    const dockedStrip = document.querySelector<HTMLElement>('[data-part="strip"]')!;
    pointer(dockedStrip, 'pointerdown', 960, 120);
    pointer(window, 'pointerup', 960, 120);
    click('Undock');
    const savedAfterUndock = JSON.parse(localStorage.getItem(boardStorageName)!).board;
    const undockedPanel = savedAfterUndock.panels.find((p: { id: string }) => p.id === 'tall-layers');
    expect(undockedPanel.dock).toBeUndefined();
    expect(undockedPanel.parts[0].span).toEqual({ columns: 3, rows: 32 });

    // 3) Deliberate 600ms dwell over target-tools merges the strip into target-tools.
    const undockedStrip = document.querySelector<HTMLElement>('[data-part="strip"]')!;
    pointer(undockedStrip, 'pointerdown', 100, 100);
    pointer(window, 'pointermove', 490, 290);
    vi.advanceTimersByTime(600);
    flush();
    pointer(window, 'pointerup', 490, 290);

    const savedAfterMerge = JSON.parse(localStorage.getItem(boardStorageName)!).board;
    expect(savedAfterMerge.panels).toHaveLength(1);
    expect(savedAfterMerge.panels[0].parts).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

it('takes a docked panel off its edge when its resize corner is dragged up, and keeps its bar clear of the Edit bar', () => {
  const docked = {
    panels: [
      {
        id: 'tall-layers',
        at: { x: 0, y: 0 },
        dock: 'left',
        parts: [{ id: 'strip', kind: 'layers:strip', cell: { column: 0, row: 0 }, span: { columns: 3, rows: 32 } }]
      }
    ]
  };
  localStorage.setItem(boardStorageName, JSON.stringify({ version: 5, board: docked }));
  mount(28);
  enterEdit();

  const strip = document.querySelector<HTMLElement>('[data-part="strip"]')!;
  pointer(strip, 'pointerdown', 40, 120);
  pointer(window, 'pointerup', 40, 120);

  const bar = document.querySelector<HTMLElement>('[aria-label="Selected parts"]')!;
  const editBar = document.querySelector<HTMLElement>('[aria-label="Edit layout"]')!;
  expect(parseFloat(bar.style.top)).toBeGreaterThan(parseFloat(editBar.style.top));

  // The handle sits on the corner the docked part shows, inside the view, not where its stored 32 rows would end.
  const corner = document.querySelector<HTMLElement>('[aria-label="Resize"]')!;
  const pitch = 28 + 4;
  expect(parseFloat(corner.style.top)).toBe(parseFloat(strip.style.height));
  expect(parseFloat(corner.style.top)).toBeLessThan(32 * pitch - 4);
  pointer(corner, 'pointerdown', 90, 700);
  pointer(window, 'pointermove', 90, 700 - pitch * 6);
  expect(document.querySelector('[data-panel="tall-layers"]')?.hasAttribute('data-dock')).toBe(false);
  pointer(window, 'pointerup', 90, 700 - pitch * 6);

  const saved = JSON.parse(localStorage.getItem(boardStorageName)!).board.panels[0];
  expect(saved.dock).toBeUndefined();
  expect(saved.parts[0].span.columns).toBe(3);
  expect(saved.parts[0].span.rows).toBeLessThan(32);
  const panel = document.querySelector<HTMLElement>('[data-panel="tall-layers"]')!;
  expect(parseFloat(panel.style.left)).toBe(0);
  expect(parseFloat(panel.style.top)).toBe(0);
});

/** Each part's text on the board, by its id. */
function boardText() {
  return new Map(
    [...document.querySelectorAll<HTMLElement>('[data-panel] [data-part]')].map((part) => [
      part.getAttribute('data-part')!,
      part.textContent ?? ''
    ])
  );
}

/** The area in square CSS pixels the board's plates take. */
function plateArea() {
  return [...document.querySelectorAll<HTMLElement>('[data-panel]')].reduce(
    (sum, panel) => sum + parseFloat(panel.style.width) * parseFloat(panel.style.height),
    0
  );
}

/** The default board as it was composed for 44 px cells, before 2026-11-19. */
const boardAt44 = (() => {
  const part = (id: string, kind: string, column: number, row: number, columns = 1, rows = 1, look?: string) => ({
    id,
    kind,
    cell: { column, row },
    span: { columns, rows },
    ...(look ? { looks: { [`${columns}x${rows}`]: look } } : {})
  });
  return {
    panels: [
      {
        id: 'tools',
        at: { x: 0.02, y: 0.12 },
        parts: [
          part('soft', 'preset:builtin:soft-round', 0, 0, 3, 2),
          part('brushes', 'action:brushes', 0, 2, 3),
          part('eraser', 'action:eraser', 0, 3, 3),
          part('lasso', 'action:lasso', 0, 4),
          part('fill', 'action:fill', 1, 4),
          part('transform', 'action:transform', 2, 4),
          part('undo', 'action:undo', 0, 5),
          part('redo', 'action:redo', 1, 5),
          part('size-knob', 'value:size', 2, 5),
          part('local-undo', 'action:local-undo', 0, 6, 3),
          part('brush-editor', 'action:brush-editor', 0, 8, 3),
          part('file', 'action:file', 0, 7, 3)
        ]
      },
      {
        id: 'colors',
        at: { x: 0.3, y: 0.02 },
        parts: [
          part('color', 'color:swatch', 0, 0, 2, 2),
          part('hue', 'value:hue', 2, 0, 5),
          part('brightness', 'value:brightness', 2, 1, 5)
        ]
      },
      {
        id: 'stroke',
        at: { x: 0.95, y: 0.3 },
        parts: [part('size', 'value:size', 0, 0, 1, 4), part('opacity', 'value:opacity', 1, 0, 1, 4)]
      },
      {
        id: 'layers-panel',
        at: { x: 0.17, y: 0.5 },
        floating: true,
        parts: [
          part('layers-name', 'layers:name', 0, 0, 5),
          part('layers-blend', 'layers:blend', 0, 1, 3),
          part('layers-opacity', 'value:layer-opacity', 3, 1, 2, 1, 'number'),
          ...['lock', 'clip', 'up', 'down', 'merge-down'].map((kind, column) =>
            part(`layers-${kind}`, `layer:${kind}`, column, 2)
          ),
          part('layers-list', 'layers:list', 0, 3, 5, 5, 'wide'),
          ...['add', 'duplicate', 'delete'].map((kind, column) => part(`layers-${kind}`, `layer:${kind}`, column, 8)),
          part('layers-smooth', 'layers:smooth-color', 3, 8, 2)
        ]
      }
    ]
  };
})();

it('redraws a brush tile with the brush as edited in the studio, marked modified, after Done', async () => {
  storeParts(['preset:builtin:soft-round', 'action:brush-editor']);
  mount();
  await vi.waitFor(() => expect(wiring.sampleUpdates).toHaveBeenCalled());
  const tile = () => document.querySelector<HTMLElement>('[data-part-kind="preset:builtin:soft-round"] button')!;
  expect(tile().getAttribute('aria-label')).toBe('Soft round');
  const painted = wiring.sampleUpdates.mock.calls.length;

  const dialog = openStudio();
  const editor = wiring.session!.commands.brushStudio;
  expect(await editor.update(getBrushSetting('flow')!.write(editor.view()!, 20 as never))).toBe(true);
  flush();
  click('Done');
  expect(dialog.isConnected).toBe(false);

  await vi.waitFor(() => expect(wiring.sampleUpdates.mock.calls.length).toBeGreaterThan(painted));
  const sample = wiring.sampleUpdates.mock.calls.at(-1)![0] as { brush: { flow: number } };
  expect(sample.brush.flow).toBeCloseTo(0.2);
  expect(tile().getAttribute('aria-label')).toBe('Soft round, modified');
});

it('titles the studio by the eraser and the brush it uses while the eraser erases with the brush', () => {
  storeParts(['action:brush-editor']);
  mount();
  wiring.session!.tools.chooseTool('eraser');
  flush();
  expect(openStudio().querySelector('h1')!.textContent).toBe('Eraser · uses Soft round');
  click('Done');
  wiring.session!.tools.chooseTool('brush');
  flush();
  expect(openStudio().querySelector('h1')!.textContent).toBe('Soft round');
});

it('switches to the eraser for the Eraser brush chosen on the brush tool, rather than make the brush erase', () => {
  mount();
  const { session } = wiring;
  expect(session!.tools.tool()).toBe('brush');
  session!.tools.usePreset('builtin:eraser');
  flush();
  expect(session!.tools.tool()).toBe('eraser');
  expect(session!.tools.current().tool).toBe('eraser');
  session!.tools.chooseTool('brush');
  flush();
  expect(session!.tools.brushTools.preset()).toBe('builtin:soft-round');
});

it('offers the eraser mode in the Brushes popup while the eraser is the tool', () => {
  storeParts(['action:brushes']);
  mount();
  const open = () => {
    document.querySelector<HTMLButtonElement>('[data-part-kind="action:brushes"] button')!.click();
    flush();
  };
  const toggle = () => document.querySelector<HTMLButtonElement>('[role="switch"]');
  open();
  expect(document.querySelector('[aria-label="Brush sets"]')).not.toBeNull();
  expect(toggle()).toBeNull();
  wiring.session!.tools.chooseTool('eraser');
  flush();
  open();
  expect(toggle()!.textContent).toBe('Erase with the current brush');
  expect(toggle()!.getAttribute('aria-checked')).toBe('true');
  toggle()!.click();
  flush();
  expect(wiring.session!.tools.brushTools.eraserMode()).toBe('preset');
  expect(toggle()!.getAttribute('aria-checked')).toBe('false');
  toggle()!.click();
  flush();
  expect(wiring.session!.tools.brushTools.eraserMode()).toBe('clear');
});

it('shows SelectionActions in Lasso and returns directly to brush when tapping Brushes, then opens the library on the next tap', () => {
  storeParts(['action:brushes']);
  mount();
  const session = wiring.session!;
  const brushesButton = () => document.querySelector<HTMLButtonElement>('[data-part-kind="action:brushes"] button')!;
  expect(document.querySelector('[role="toolbar"][aria-label="Selection actions"]')).toBeNull();
  session.tools.chooseTool('lasso');
  flush();
  expect(session.tools.tool()).toBe('lasso');
  expect(document.querySelector('[role="toolbar"][aria-label="Selection actions"]')).not.toBeNull();
  brushesButton().click();
  flush();
  expect(session.tools.tool()).toBe('brush');
  expect(document.querySelector('[role="toolbar"][aria-label="Selection actions"]')).toBeNull();
  expect(document.querySelector('[aria-label="Brush sets"]')).toBeNull();
  brushesButton().click();
  flush();
  expect(document.querySelector('[aria-label="Brush sets"]')).not.toBeNull();
});

it('tells how to keep a setting on the board until one has been put there from the studio', () => {
  storeParts(['action:brush-editor']);
  mount();
  let dialog = openStudio();
  const hint = () => dialog.querySelector('[data-pin-hint]');
  expect(hint()!.textContent).toBe('Drag  to keep a setting on the board');
  expect(hint()!.querySelector('svg')).not.toBeNull();
  const grip = dialog.querySelector<HTMLElement>('[aria-label="Put Flow on the board"]')!;
  expect(grip.querySelector('svg')).not.toBeNull();
  expect(grip.title).toBe('Drag to keep Flow on the board');
  grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  flush();
  expect(hint()).toBeNull();
  expect(localStorage.getItem(pinHintStorageName)).toBe('1');

  click('Done');
  dispose?.();
  dispose = undefined;
  mount();
  dialog = openStudio();
  expect(hint()).toBeNull();
});

it("names a studio row by the setting's own label under its section, and its part on the board by its full name", () => {
  storeParts(['action:brush-editor']);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1024, 768));
  mount();
  const dialog = openStudio();
  category(dialog, 'Shape dynamics');
  const row = dialog.querySelector<HTMLElement>('[data-part-kind="value:brush:abr-shapeDynamics-sizeJitter"]')!;
  expect(row.textContent).toContain('Jitter');
  expect(row.textContent).not.toContain('Size jitter');
  const grip = dialog.querySelector<HTMLElement>('[aria-label="Put Size jitter on the board"]')!;
  grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  flush();
  const placed = document.querySelector<HTMLElement>(
    '[data-panel] [data-part-kind="value:brush:abr-shapeDynamics-sizeJitter"]'
  )!;
  expect(placed.textContent).toContain('Size jitter');
});

it('makes every studio row at least a finger high, and its grip as wide', () => {
  const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'LegoStudio.module.css'), 'utf8');
  const rule = new RegExp(`^\\.studioSetting \\{([\\s\\S]*?)^\\}`, 'm').exec(css)![1]!;
  expect(rule).toMatch(/grid-template-columns: var\(--lego-hit-size\) minmax\(0, 1fr\);/);
  expect(rule).toMatch(/height: max\(var\(--lego-cell\), var\(--lego-hit-size\)\);/);
});

it('keeps the board working while the brush studio fails, and Close lets it open afresh', () => {
  storeParts(['action:brush-editor', 'action:undo']);
  mount();
  wiring.failing = 'studio';
  document.querySelector<HTMLButtonElement>('[data-part-kind="action:brush-editor"] button')!.click();
  flush();
  expect(document.querySelector('[aria-label="The brush studio failed"]')).not.toBeNull();
  expect(document.querySelector('[data-part-kind="action:undo"]')).not.toBeNull();
  wiring.failing = undefined;
  click('Close');
  expect(document.querySelector('[aria-label="The brush studio failed"]')).toBeNull();
  openStudio();
});

it('keeps the editor when the board fails and brings the board back with Reset layout', () => {
  storeParts(['action:undo']);
  wiring.failing = 'board';
  mount();
  expect(document.querySelector('[aria-label="The board failed"]')).not.toBeNull();
  expect(document.querySelector('canvas')).not.toBeNull();
  wiring.failing = undefined;
  click('Reset layout');
  expect(document.querySelector('[aria-label="The board failed"]')).toBeNull();
  expect(document.querySelector('[data-part-kind="action:brush-editor"]')).not.toBeNull();
});

it('keeps the board in Edit when Parts and Options fails, showing the failure only while it is open', () => {
  storeParts(['action:undo']);
  wiring.failing = 'catalog';
  mount();
  expect(document.querySelector('[aria-label="Parts and Options failed"]')).toBeNull();
  enterEdit();
  wiring.services!.operators.dispatch('studio.openOptions');
  flush();
  expect(document.querySelector('[aria-label="Parts and Options failed"]')).not.toBeNull();
  expect(document.querySelector('[data-part-kind="action:undo"]')).not.toBeNull();
  click('Close');
  expect(document.querySelector('[aria-label="Parts and Options failed"]')).toBeNull();
  expect(document.querySelector('[aria-label="Edit layout"]')).not.toBeNull();
});

it('opens a saved board with the retired prototype strip and preserves its other panel', () => {
  const panels = ['layers:strip-prototype', 'action:undo'].map((kind, index) => ({
    id: `panel-${index}`,
    at: { x: 0.1 + index * 0.4, y: 0.1 },
    parts: [{ id: `part-${index}`, kind, cell: { column: 0, row: 0 }, span: { columns: 2, rows: 2 } }]
  }));
  const saved = JSON.stringify({ version: 5, board: { panels } });
  localStorage.setItem(boardStorageName, saved);
  mount();

  expect(document.querySelector('[aria-label="Missing part: layers:strip-prototype"]')).not.toBeNull();
  expect(document.querySelector('[data-panel="panel-1"] [data-part-kind="action:undo"] button')).not.toBeNull();
  expect(localStorage.getItem(boardStorageName)).toBe(saved);
});

it("keeps the pen's carried part when a finger presses another part mid-drag", () => {
  storeParts(['action:undo', 'action:redo']);
  mount();
  enterEdit();
  const carried = document.querySelector<HTMLElement>('[data-part="test-0"]')!;
  carried.getBoundingClientRect = () => new DOMRect(12, 12, 44, 28);
  const by = (target: EventTarget, type: string, id: number, kind: string, x: number, y: number) => {
    const event = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true });
    Object.defineProperties(event, { pointerId: { value: id }, pointerType: { value: kind } });
    target.dispatchEvent(event);
    flush();
  };
  by(carried, 'pointerdown', 1, 'pen', 20, 20);
  // Below the parts, left of the finger, so the default left-hand palm rejection lets the finger through.
  by(window, 'pointermove', 1, 'pen', 10, 400);
  // The board shows the panel without the carried part now, the touched part in a new element.
  const touchedNow = document.querySelector<HTMLElement>('[data-part="test-1"]')!;
  touchedNow.getBoundingClientRect = () => new DOMRect(12, 12, 44, 28);
  by(touchedNow, 'pointerdown', 2, 'touch', 20, 20);
  by(window, 'pointermove', 2, 'touch', 600, 300);
  by(window, 'pointerup', 2, 'touch', 600, 300);
  by(window, 'pointermove', 1, 'pen', 500, 500);
  by(window, 'pointerup', 1, 'pen', 500, 500);
  const panels: { id: string; parts: { id: string }[] }[] = JSON.parse(localStorage.getItem(boardStorageName)!).board
    .panels;
  const home = (id: string) => panels.find((panel) => panel.parts.some((part) => part.id === id))?.id;
  expect(home('test-1')).toBe('test-panel');
  expect(home('test-0')).not.toBe('test-panel');
});

it("cancels a part lifted from the studio's row on the top capsule, without Edit", () => {
  storeParts(['action:brush-editor']);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.getAttribute('role') === 'status' && this.textContent?.includes('Drop to')) {
      return new DOMRect(400, 14, 220, 44);
    }

    return new DOMRect(0, 0, 1024, 768);
  });
  mount(28);
  const dialog = openStudio();
  const grip = dialog.querySelector<HTMLElement>('[aria-label="Put Flow on the board"]')!;
  pointer(grip, 'pointerdown', 20, 200);
  pointer(grip, 'pointermove', 300, 400);
  expect(document.body.textContent).toContain('Drop to cancel');
  pointer(grip, 'pointermove', 480, 28);
  pointer(grip, 'pointerup', 480, 28);
  expect(document.querySelector('[data-panel] [data-part-kind="value:brush:flow"]')).toBeNull();
  expect(dialog.hasAttribute('data-away')).toBe(false);
  expect(dialog.querySelector('[aria-label="Put Flow on the board"]')).not.toBeNull();
});

it('opens Interface on a Back with nothing open, and lets an Escape with nothing open through', async () => {
  storeParts(['action:undo']);
  mount();
  const dispatched: string[] = [];
  wiring.session!.commands.operators.observe((event) => dispatched.push(event.id));
  pressShortcut('Escape');
  replyToEscape();
  await vi.waitFor(() => expect(dispatched).toEqual(['session.cancel']));
  expect(optionsSheet()).toBeNull();

  pressBack();
  expect(optionsSheet()?.querySelector('section[data-section="interface"]')).not.toBeNull();
});

it('closes the popup on Escape, and edit mode on Back, one at a time', () => {
  storeParts(['action:file', 'color:swatch']);
  mount();
  document.querySelector<HTMLButtonElement>('[data-part-kind="action:file"] button')!.click();
  flush();
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  pressShortcut('Escape');
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(optionsSheet()).toBeNull();

  enterEdit();
  expect(document.querySelector('[aria-label="Edit layout"]')).not.toBeNull();
  pressBack();
  expect(document.querySelector('[aria-label="Edit layout"]')).toBeNull();
  expect(optionsSheet()).toBeNull();
});

it('does not ask the faces to lay out again when the open popup is opened again from its part', () => {
  storeParts(['action:file']);
  mount();
  /** A real press on the part: the pointer events, then the click they end in. */
  const open = () => {
    const opener = document.querySelector<HTMLButtonElement>('[data-part-kind="action:file"] button')!;
    pointer(opener, 'pointerdown', 0, 0);
    pointer(opener, 'pointerup', 0, 0);
    opener.click();
    flush();
  };

  open();
  const menu = document.querySelector('[role="menu"]');
  expect(menu).not.toBeNull();
  const before = wiring.invalidations;
  open();
  expect(document.querySelector('[role="menu"]')).toBe(menu);
  expect(wiring.invalidations).toBe(before);
});

it('dismisses the popup on a press outside it and lets the press go on', () => {
  storeParts(['action:file']);
  mount();
  document.querySelector<HTMLButtonElement>('[data-part-kind="action:file"] button')!.click();
  flush();
  const menu = document.querySelector('[role="menu"]')!;
  const inside = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
  menu.dispatchEvent(inside);
  flush();
  expect(document.querySelector('[role="menu"]')).toBe(menu);

  const outside = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
  document.body.dispatchEvent(outside);
  flush();
  expect(outside.defaultPrevented).toBe(false);
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it('closes a note popup on a press of its own control, which is no opener to exempt', async () => {
  storeParts(['action:fill']);
  mount();
  await readyEngine();
  const fill = document.querySelector<HTMLButtonElement>('button[aria-label="Fill"]')!;
  fill.click();
  flush();
  expect(document.body.textContent).toContain('Fill paints inside a selection');

  fill.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
  flush();
  expect(document.body.textContent).not.toContain('Fill paints inside a selection');
});

it('closes the popup as Options or the ABR viewer opens', () => {
  storeParts(['action:file']);
  mount();
  for (const operator of ['studio.openOptions', 'studio.openAbrViewer']) {
    document.querySelector<HTMLButtonElement>('[data-part-kind="action:file"] button')!.click();
    flush();
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    wiring.services!.operators.dispatch(operator);
    flush();
    expect(document.querySelector('[role="menu"]'), operator).toBeNull();
    pressShortcut('Escape');
  }
});

it('keeps the closed ABR viewer mounted, and unmounts it when its failure card is closed', async () => {
  storeParts(['action:undo']);
  mount();
  const viewer = () => document.querySelector<HTMLDialogElement>('dialog[aria-label="ABR brush editor"]');
  wiring.services!.operators.dispatch('studio.openAbrViewer');
  flush();
  const first = viewer()!;
  expect(first.open).toBe(true);
  pressShortcut('Escape');
  expect(viewer()).toBe(first);
  expect(first.open).toBe(false);
  wiring.services!.operators.dispatch('studio.openAbrViewer');
  flush();
  expect(viewer()).toBe(first);
  expect(first.open).toBe(true);
  pressShortcut('Escape');

  wiring.failing = 'abr';
  dispose!();
  document.body.replaceChildren();
  mount();
  wiring.services!.operators.dispatch('studio.openAbrViewer');
  flush();
  expect(document.querySelector('[aria-label="The brush file viewer failed"]')).not.toBeNull();
  wiring.failing = undefined;
  click('Close');
  expect(document.querySelector('[aria-label="The brush file viewer failed"]')).toBeNull();
  expect(viewer()).toBeNull();
  // Escape has nothing left to close, and the viewer opens afresh.
  const dispatched: string[] = [];
  wiring.session!.commands.operators.observe((event) => dispatched.push(event.id));
  pressShortcut('Escape');
  replyToEscape();
  await vi.waitFor(() => expect(dispatched).toEqual(['session.cancel']));
  wiring.services!.operators.dispatch('studio.openAbrViewer');
  flush();
  expect(viewer()?.open).toBe(true);
});

it('sees each UI transition at once: modals opened in one event close topmost first in that event', () => {
  storeParts(['action:options', 'action:brush-editor']);
  mount();
  // No flush between the opens and the Escape: each reads the state the previous one left.
  wiring.services!.operators.dispatch('studio.openOptions');
  wiring.services!.operators.dispatch('studio.openBrushEditor');
  const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
  window.dispatchEvent(escape);
  flush();
  expect(document.querySelector('dialog[aria-label="Brush studio"]')).toBeNull();
  expect(optionsSheet()?.open).toBe(true);

  // Entering edit mode and pressing Back in one event leaves edit mode again.
  wiring.services!.operators.dispatch('studio.editLayout');
  window.dispatchEvent(new Event('pointerdown'));
  window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
  flush();
  expect(optionsSheet()).toBeNull();
  expect(document.querySelector('[aria-label="Edit layout"]')).toBeNull();
});

/** A browser Back as the page's guard receives it: a press arms the guard, then `popstate` lands on it. */
function pressBack() {
  window.dispatchEvent(new Event('pointerdown'));
  window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
  flush();
}

it('measures the GPU faces after each UI transition, never for a no-op, and never in DOM face mode', () => {
  storeParts(['action:options', 'action:brush-editor']);
  const frames = new Map<number, FrameRequestCallback>();
  let frameId = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  // The face layout's coalesced frame callback is its `measure`.
  const measures = () => [...frames.values()].filter((callback) => callback.name === 'measure').length;
  const settle = () => {
    for (let round = 0; round < 5 && frames.size > 0; round++) {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((callback) => callback(0));
      flush();
    }
  };
  mount();
  const operators = wiring.services!.operators;
  const steps: [string, () => void][] = [
    ['open Options', () => operators.dispatch('studio.openOptions')],
    ['open the studio over it', () => operators.dispatch('studio.openBrushEditor')],
    ['measure in the open studio', () => operators.dispatch('studio.openPen', { measure: true })],
    ['Escape the studio', () => pressShortcut('Escape')],
    ['Escape Options', () => pressShortcut('Escape')],
    ['open the ABR viewer', () => operators.dispatch('studio.openAbrViewer')],
    ['Escape the viewer', () => pressShortcut('Escape')]
  ];

  expect(wiring.session!.host.developer.faceMode()).toBe('dom');
  for (const [step, run] of steps) {
    run();
    flush();
    expect(measures(), step).toBe(0);
    settle();
  }

  wiring.session!.host.developer.setFaceMode('gpu-canvas');
  flush();
  settle();
  for (const [step, run] of steps) {
    run();
    flush();
    expect(measures(), step).toBe(1);
    settle();
  }

  // Nothing to close: no transition, no measure.
  pressShortcut('Escape');
  expect(measures()).toBe(0);
});

// @vitest-environment jsdom
import type { RendererToolState } from '@app-game/abr-paint/gpu/toolState';
import { defaultBrush } from '@app-game/paint-core/brush';
import { defaultCamera } from '@app-game/paint-core/camera';
import { createDocument } from '@app-game/paint-core/document';
import { createOperationCommand, documentOperations } from '@app-game/paint-core/operations/document';
import type { EditReceipt, PaintEvent, SelectionEvent } from '@app-game/paint-core/protocol';
import { emptySummary } from '@app-game/paint-core/selectionMask';
import { defaultPaintSymmetry } from '@app-game/paint-core/symmetry';
import { render } from '@solidjs/web';
import { ok } from 'neverthrow';
import { createEffect, createRoot, createSignal, flush, Show } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import type { PaintError } from '../../shared/errors';
import { sampledPreset } from '../../../tests/sampledPreset';
import { createAbrPresets } from '../abr';
import { createBrushTools } from '../brush';
import { createBrushLibrary, createPresetUploads } from '../brush-library';
import { PaintCanvas } from '../canvas';
import { createDeveloperSettings } from '../developer';
import { createOperatorDispatcher, createOperatorRegistry, createPaintShortcuts, defineOperator } from '../operators';
import { createSymmetry } from '../symmetry';
import {
  createPaintEngine,
  type EngineCommand,
  type EngineHandlers,
  type EngineInit,
  type ExecutionMode
} from '../engine';
import { createLegacyLegoSession } from './legacyLegoSession';
import { describePaintFeatures } from './sessionFeatures';

// The drawing engine assembled with the brush tools, preset uploads, symmetry and shortcuts that must survive its
// replacement. The session composes these features, so the test lives here.
const transports = vi.hoisted(() => ({ opened: [] as FakeTransport[] }));
vi.mock('../engine/openPaintTransport', () => ({
  openPaintTransport: (mode: ExecutionMode, canvas: HTMLCanvasElement, init: EngineInit, handlers: EngineHandlers) => {
    const transport = {
      mode, canvas, init, handlers, generation: transports.opened.length + 1,
      post: vi.fn(() => ok()), close: vi.fn()
    };
    transports.opened.push(transport);
    return ok(transport);
  }
}));

type FakeTransport = {
  mode: ExecutionMode;
  canvas: HTMLCanvasElement;
  init: EngineInit;
  handlers: EngineHandlers;
  generation: number;
  post: ReturnType<typeof vi.fn<(command: EngineCommand) => ReturnType<typeof ok>>>;
  close: ReturnType<typeof vi.fn>;
};

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  transports.opened.length = 0;
  document.body.replaceChildren();
  history.replaceState(null, '', '/');
});

it('routes selection and frame events to session features and waits for preset restoration on ready', async () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  try {
    const legacy = createRoot((stop) => {
      dispose = stop;
      const legacy = createLegacyLegoSession();
      const { session } = legacy;
      createEffect(session.document.engine.mode, (mode) => session.document.connectCanvas(document.createElement('canvas'), mode));
      return legacy;
    });
    const { session } = legacy;
    session.host.setEditor(document.body);
    for (const key of ['send', 'operate', 'runEdit', 'runBrushCommand', 'exportFile']) {
      expect(session.document.engine).not.toHaveProperty(key);
      expect(legacy.engine).not.toHaveProperty(key);
      expect(legacy).not.toHaveProperty(key);
    }
    const features = describePaintFeatures();
    expect(features.map(({ id }) => id).sort()).toEqual(Object.keys(session).sort());
    for (const { id, provides } of features) {
      expect([...provides].sort()).toEqual(Object.keys(session[id]).sort());
    }
    for (const { commands, selection, transform, symmetry, drawingFolder } of [
      { commands: session.commands, ...session.canvas, ...session.document }, { commands: legacy, ...legacy }
    ]) {
      expect(commands).not.toHaveProperty('edit');
      expect(selection).not.toHaveProperty('action');
      expect(selection).not.toHaveProperty('selectAll');
      expect(transform).not.toHaveProperty('end');
      expect(symmetry).not.toHaveProperty('update');
      expect(drawingFolder).toEqual({ status: expect.any(Function), supported: expect.any(Boolean) });
    }
    session.host.developer.setPerformanceMonitor(true);
    flush();
    const transport = transports.opened[0]!;
    reply(transport, { type: 'selection', selection: emptySummary, hasClipboard: true });
    expect(session.canvas.selection.hasClipboard()).toBe(true);

    reply(transport, { type: 'frame', renderMs: 2, queueWaitMs: 5 });
    expect(session.host.monitor.samples()).toMatchObject([{ cpuMs: 2, gpuMs: 5 }]);

    // Preset restoration waits for the brush library and tool settings to load before enabling edits.
    reply(transport, { type: 'ready' });
    expect(session.document.ready()).toBe(false);
    await session.tools.loaded;
    await vi.waitFor(() => {
      flush();
      expect(session.document.ready()).toBe(true);
    });
  } finally {
    dispose?.();
    dispose = undefined;
    transports.opened[0]?.handlers.message({ type: 'disposed' });
    vi.unstubAllGlobals();
  }
});

it.each([false, true])(
  'switches execution mode, keeping the document, UI settings and a selected preset (ABR: %s)',
  async (withTip) => {
    history.replaceState(null, '', '/');
    const editor = await mount();
    const { engine, tools, symmetry, presets, developer } = editor;
    const originalCanvas = document.querySelector('canvas')!;
    const stage = originalCanvas.parentElement;
    const first = transports.opened[0]!;
    expect(first.mode).toBe('worker');
    expect(first.canvas).toBe(originalCanvas);

    const settings = { ...defaultPaintSymmetry(), mode: 'mandala' as const, x: -51, segments: 7 };
    expect(symmetry.update(settings)).toBe(false);
    expect(symmetry.symmetry()).toEqual(defaultPaintSymmetry());
    reply(first, { type: 'ready' });
    expect(symmetry.update(settings)).toBe(true);
    expect(first.post).toHaveBeenLastCalledWith({
      type: 'operation', operation: { id: documentOperations.feature.id, params: { feature: 'symmetry', command: settings } },
      requestId: expect.any(String)
    });
    const featureEdit = first.post.mock.lastCall?.[0];
    if (featureEdit?.type !== 'operation') {
      throw new Error('Expected a correlated symmetry edit.');
    }
    const savedDocument = { ...stateEvent('saved'), features: { symmetry: settings } };
    reply(first, savedDocument);
    reply(first, { type: 'operated', requestId: featureEdit.requestId, result: { ok: true, value: { status: 'committed' } } });

    if (withTip) {
      const applying = presets.usePreset(sampledPreset(), 'abr:ink');
      await vi.waitFor(() => expect(uploaded(first)).toBeDefined());
      confirmUpload(first);
      expect(await applying).toEqual(ok());
      flush();
      expect(tools.brush().engine).toEqual(sampledPreset().engine);
    }

    tools.updateBrush({ size: 123, color: '#123456', backgroundColor: '#abcdef' });
    flush();
    tools.chooseTool('eraser');
    flush();
    tools.chooseTool('brush');
    flush();
    expect(tools.brush()).toMatchObject({ color: '#123456', backgroundColor: '#abcdef' });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
    flush();
    expect(tools.brush()).toMatchObject({ color: '#abcdef', backgroundColor: '#123456' });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', repeat: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', altKey: true }));
    flush();
    expect(tools.brush()).toMatchObject({ color: '#abcdef', backgroundColor: '#123456' });
    expect(developer.adaptiveQuality()).toBe(true);
    developer.setAdaptiveQuality(false);
    developer.setLiveTail(false);
    developer.setShowPenCursor(true);
    developer.setDebug(true);
    flush();

    expect(engine.switchMode('main')).toBe(true);
    flush();
    expect(first.post).toHaveBeenLastCalledWith({ type: 'checkpoint', includeTools: true });
    expect(engine.switching()).toBe(true);
    expect(engine.canEdit()).toBe(false);
    expect(symmetry.update(defaultPaintSymmetry())).toBe(false);
    expect(symmetry.symmetry()).toEqual(settings);
    reply(first, { type: 'error', recoverable: false, message: 'Storage is full' });
    expect(engine.switching()).toBe(false);
    expect(editor.error()).toMatchObject({ kind: 'engine', code: 'failed', message: 'Storage is full' });
    expect(symmetry.symmetry()).toEqual(settings);
    expect(tools.brush()).toMatchObject({ color: '#abcdef', backgroundColor: '#123456' });
    expect(document.querySelector('canvas')).toBe(originalCanvas);
    expect(transports.opened).toHaveLength(1);
    expect(first.close).not.toHaveBeenCalled();

    expect(engine.switchMode('main')).toBe(true);
    flush();
    const tools2: RendererToolState = {
      version: 1,
      mixer: withTip
        ? {
            key: 'previous-mixer',
            color: '#123456',
            remaining: 0.125,
            settings: { load: 0.75, autoFill: false, autoClean: false },
            pixels: new Uint8Array(3 * 256 * 256 * 8)
          }
        : undefined
    };
    const historySource = { id: 7, label: 'State 7', layers: [] };
    reply(first, { type: 'checkpointed', tools: tools2, historySource });
    expect(first.post).toHaveBeenLastCalledWith({ type: 'dispose' });
    expect(document.querySelector('canvas')).toBe(originalCanvas);
    const lateMessage = first.handlers.message;
    reply(first, { type: 'disposed' });
    expect(first.close).toHaveBeenCalledOnce();
    expect(transports.opened).toHaveLength(2);
    const replacement = document.querySelector('canvas')!;
    expect(replacement).not.toBe(originalCanvas);
    expect(replacement.parentElement).toBe(stage);
    expect(engine.switching()).toBe(true);
    const second = transports.opened[1]!;
    expect(second).toMatchObject({ mode: 'main', canvas: replacement });
    // Identity, not toMatchObject: comparing the 1.5 MiB Mixer pixels element by element times out on CI runners.
    expect(second.init).toMatchObject({ historySource });
    expect(second.init?.tools).toBe(tools2);

    reply(second, savedDocument);
    reply(second, { type: 'ready' });
    if (withTip) {
      expect(engine.ready()).toBe(false);
      expect(engine.switching()).toBe(true);
      expect(editor.library.find(tools.preset()!)?.name).toBe('Ink');
      await vi.waitFor(() => expect(uploaded(second)).toBeDefined());
      confirmUpload(second);
      await vi.waitFor(() => {
        flush();
        expect(engine.ready()).toBe(true);
      });
      expect(tools.brush().engine).toEqual(sampledPreset().engine);
    }

    expect(engine.switching()).toBe(false);
    expect(engine.mode()).toBe('main');
    expect(new URL(location.href).searchParams.get('paintThread')).toBe('main');
    expect(engine.canEdit()).toBe(true);
    expect(symmetry.symmetry()).toEqual(settings);
    expect(tools.brush().size).toBe(123);
    expect(tools.brush()).toMatchObject({ color: '#abcdef', backgroundColor: '#123456' });
    if (withTip) {
      const ink = tools.preset();
      tools.selectPreset('builtin:soft-round', 'brush');
      flush();
      expect(tools.brush().engine).toBeUndefined();
      expect(tools.brush().size).toBe(defaultBrush().size);
      // The ink preset remembers its size change.
      tools.selectPreset(ink, 'brush');
      flush();
      expect(tools.brush().size).toBe(123);
      expect(tools.brush().engine?.id).toBe('abr');
    }

    expect(developer.adaptiveQuality()).toBe(false);
    expect(second.post).toHaveBeenCalledWith({ type: 'adaptive-quality', enabled: false });
    expect(developer.showPenCursor()).toBe(true);
    expect(second.post).toHaveBeenCalledWith({ type: 'live-tail', enabled: false });
    expect(second.post).toHaveBeenCalledWith({ type: 'debug', enabled: true });
    editor.clearError();
    lateMessage({ type: 'error', message: 'Retired engine', recoverable: false });
    flush();
    expect(editor.error()).toBeUndefined();

    dispose?.();
    dispose = undefined;
    expect(second.post).toHaveBeenLastCalledWith({ type: 'dispose' });
    expect(second.close).not.toHaveBeenCalled();
    reply(second, { type: 'disposed' });
    expect(second.close).toHaveBeenCalledOnce();
  }
);

it('correlates debug replies by ID and observes the transport traffic', async () => {
  const observer = { command: vi.fn(), event: vi.fn(), error: vi.fn() };
  const { engine } = await mount(observer);
  const transport = transports.opened[0]!;
  reply(transport, { type: 'ready' });
  expect(transport.init.debugBridge).toBe(true);

  const hash = engine.debug!.probe({ kind: 'document-hash' });
  const tiles = engine.debug!.probe({ kind: 'layer-tile-hashes' });
  const requests = transport.post.mock.calls.flatMap(([command]) => command.type === 'debug-probe' ? [command] : []);
  const [first, second] = requests;
  expect(requests).toHaveLength(2);
  expect(first?.requestId).not.toBe(second?.requestId);
  const tileReply: PaintEvent = {
    type: 'debug-probed', requestId: second!.requestId, result: { ok: true, value: { kind: 'layer-tile-hashes', hashes: {} } }
  };
  reply(transport, tileReply);
  reply(transport, {
    type: 'debug-probed', requestId: first!.requestId, result: { ok: true, value: { kind: 'document-hash', hash: '1234' } }
  });
  expect(await tiles).toEqual(ok({ kind: 'layer-tile-hashes', hashes: {} }));
  expect(await hash).toEqual(ok({ kind: 'document-hash', hash: '1234' }));
  expect(observer.command).toHaveBeenCalledWith(first);
  expect(observer.event).toHaveBeenCalledWith(tileReply, transport.generation);
});

it('keeps the newest 100 edit receipts and clears them on request', async () => {
  const { engine } = await mount({ command: vi.fn(), event: vi.fn(), error: vi.fn() });
  const transport = transports.opened[0]!;
  reply(transport, { type: 'ready' });
  const receipts = Array.from({ length: 105 }, (_, index) => testReceipt(index + 1));
  for (const receipt of receipts) {
    reply(transport, { type: 'receipt', receipt });
  }

  expect(engine.debug!.receipts()).toEqual(receipts.slice(5));
  engine.debug!.clearReceipts();
  expect(engine.debug!.receipts()).toEqual([]);
});

it('returns an edit preview ID and publishes receipts without debug or a state event', async () => {
  const { engine } = await mount();
  const transport = transports.opened[0]!;
  const listener = vi.fn();
  const unsubscribe = engine.onReceipt(listener);
  reply(transport, { type: 'ready' });

  const edited = engine.runEdit({ type: 'edit', edit: 'local-undo', command: { type: 'tap', point: { x: 5, y: 5 } } });
  const command = transport.post.mock.lastCall?.[0];
  expect(command).toMatchObject({ type: 'edit', requestId: expect.any(String) });
  const value = { kind: 'taps', removed: 1 };
  reply(transport, {
    type: 'edited',
    requestId: command?.type === 'edit' ? command.requestId! : '',
    result: { ok: true, value },
    previewOpId: 8
  });
  const rollback: EditReceipt = { ...testReceipt(8), kind: 'edit', status: 'rolled-back' };
  reply(transport, { type: 'receipt', receipt: rollback });

  expect(await edited).toMatchObject({ value, previewOpId: 8 });
  expect(engine.transaction()).toBeUndefined();
  expect(engine.debug).toBeUndefined();
  expect(listener.mock.calls).toEqual([[rollback]]);
  unsubscribe();
  reply(transport, { type: 'receipt', receipt: testReceipt(9) });
  expect(listener).toHaveBeenCalledTimes(1);
});

it('receives edit receipts across worker and main engine switches', async () => {
  const { engine } = await mount({ command: vi.fn(), event: vi.fn(), error: vi.fn() });
  const worker = transports.opened[0]!;
  const workerReceipt = testReceipt(1, 'worker-before');
  reply(worker, { type: 'ready' });
  reply(worker, { type: 'receipt', receipt: workerReceipt });

  expect(engine.switchMode('main')).toBe(true);
  flush();
  reply(worker, { type: 'checkpointed' });
  const lastWorkerReceipt = testReceipt(2, 'worker-dispose');
  reply(worker, { type: 'receipt', receipt: lastWorkerReceipt });
  reply(worker, { type: 'disposed' });
  reply(worker, { type: 'receipt', receipt: testReceipt(3, 'closed-worker') });

  const main = transports.opened[1]!;
  expect(main.init.debugBridge).toBe(true);
  const mainReceipt = testReceipt(1, 'main');
  reply(main, { type: 'ready' });
  reply(main, { type: 'receipt', receipt: mainReceipt });

  expect(engine.switchMode('worker')).toBe(true);
  flush();
  reply(main, { type: 'checkpointed' });
  reply(main, { type: 'disposed' });
  const resumed = transports.opened[2]!;
  expect(resumed.init.debugBridge).toBe(true);
  const resumedReceipt = testReceipt(1, 'worker-after');
  reply(resumed, { type: 'ready' });
  reply(resumed, { type: 'receipt', receipt: resumedReceipt });

  expect(engine.debug!.receipts()).toEqual([workerReceipt, lastWorkerReceipt, mainReceipt, resumedReceipt]);
});

it('tracks commandBusy independently, routes correlated downloads, and excludes settle probes from pendingRequests', async () => {
  const observer = { command: vi.fn(), event: vi.fn(), error: vi.fn() };
  const { engine, save } = await mount(observer);
  const transport = transports.opened[0]!;
  reply(transport, { type: 'ready' });

  const settling = engine.debug!.probe({ kind: 'settle', persisted: false });
  expect(engine.debug!.pendingRequests()).toBe(0);

  const hash = engine.debug!.probe({ kind: 'document-hash' });
  const exporting = engine.exportFile('document');
  expect(engine.debug!.pendingRequests()).toBe(2);
  expect(engine.isCommandBusy()).toBe(false);

  const command = engine.runBrushCommand(defaultBrush(), { action: 'load' });
  expect(engine.isCommandBusy()).toBe(true);
  flush();
  expect(engine.commandBusy()).toBe(true);
  expect(engine.debug!.pendingRequests()).toBe(3);

  const blob = new Blob(['paint']);
  const exportCommand = transport.post.mock.calls.map(([cmd]) => cmd).find((cmd) => cmd.type === 'download');
  reply(transport, { type: 'download', requestId: exportCommand!.type === 'download' ? exportCommand!.requestId : '', blob, name: 'doc.paint' });
  expect(await exporting).toEqual(ok(blob));
  expect(save).not.toHaveBeenCalled();

  const browserDownload = new Blob(['view']);
  reply(transport, { type: 'download', blob: browserDownload, name: 'view.png' });
  expect(save).toHaveBeenCalledExactlyOnceWith(browserDownload, 'view.png');

  const brushCommand = transport.post.mock.calls.map(([cmd]) => cmd).find((cmd) => cmd.type === 'brush-command');
  reply(transport, {
    type: 'brush-command',
    requestId: brushCommand!.type === 'brush-command' ? brushCommand!.requestId : '',
    result: { ok: true, value: undefined }
  });
  expect(await command).toEqual(ok(undefined));
  flush();
  expect(engine.commandBusy()).toBe(false);
  expect(engine.debug!.pendingRequests()).toBe(1);

  const probes = transport.post.mock.calls.flatMap(([cmd]) => (cmd.type === 'debug-probe' ? [cmd] : []));
  reply(transport, {
    type: 'debug-probed',
    requestId: probes[0]!.requestId,
    result: { ok: true, value: { kind: 'settle', drawing: false, pendingSaves: 0 } }
  });
  reply(transport, {
    type: 'debug-probed',
    requestId: probes[1]!.requestId,
    result: { ok: true, value: { kind: 'document-hash', hash: 'abcd' } }
  });
  expect(await settling).toEqual(ok({ kind: 'settle', drawing: false, pendingSaves: 0 }));
  expect(await hash).toEqual(ok({ kind: 'document-hash', hash: 'abcd' }));
  expect(engine.debug!.pendingRequests()).toBe(0);
});

it('pauses on a renderer failure and resets the camera and symmetry from a restored document', async () => {
  const { engine, error, symmetry } = await mount();
  const transport = transports.opened[0]!;
  const camera = { ...defaultCamera(), x: 12, zoom: 3 };
  const features = { symmetry: { ...defaultPaintSymmetry(), mode: 'radial' as const, segments: 5 } };
  reply(transport, { type: 'ready' });
  reply(transport, { type: 'restored', camera, features });
  expect(engine.restored()).toEqual({ camera, features });
  expect(symmetry.symmetry()).toEqual(features.symmetry);
  reply(transport, { type: 'error', recoverable: true, code: 'lost', message: 'Device lost' });
  expect(engine.ready()).toBe(false);
  expect(error()).toMatchObject({ kind: 'gpu', code: 'lost' });
});

it('resets the editor when the worker fails: pauses input, ends the stroke, settles uploads and clears the selection', async () => {
  const { engine, error, onSelection } = await mount();
  const transport = transports.opened[0]!;
  reply(transport, { type: 'ready' });
  expect(engine.canEdit()).toBe(true);
  engine.send({ type: 'begin', brush: defaultBrush(), samples: [{ x: 1, y: 1, pressure: 1, time: 0 }] });
  expect(engine.isDrawing()).toBe(true);
  const upload = engine.putResources([
    { id: 'tip', width: 1, height: 1, format: 'r8unorm', pixels: new Uint8Array([255]) }
  ]);
  onSelection.mockClear();

  transport.handlers.error({ kind: 'error', cause: new ErrorEvent('error', { message: 'Worker crashed' }) });
  flush();

  expect(engine.ready()).toBe(false);
  expect(engine.canEdit()).toBe(false);
  expect(engine.isDrawing()).toBe(false);
  expect(error()).toMatchObject({ kind: 'engine', code: 'stopped', message: 'Worker crashed' });
  expect((await upload).isErr()).toBe(true);
  expect(onSelection).toHaveBeenCalledOnce();
  expect(onSelection).toHaveBeenCalledWith({
    type: 'selection',
    selection: { selected: false, inverted: false },
    hasClipboard: false
  });
});

it('restarts a stopped engine on a new canvas after asking the failed one to save and dispose', async () => {
  const { engine, error } = await mount();
  const first = transports.opened[0]!;
  reply(first, { type: 'ready' });
  reply(first, stateEvent('saving'));
  expect(engine.restart()).toBe(false);

  first.handlers.error({ kind: 'error', cause: new ErrorEvent('error', { message: 'Worker crashed' }) });
  flush();
  expect(error()).toMatchObject({ kind: 'engine', code: 'stopped' });
  window.dispatchEvent(new PageTransitionEvent('pagehide'));
  expect(first.post).toHaveBeenLastCalledWith({ type: 'save' });

  expect(engine.restart('main')).toBe(true);
  flush();
  expect(first.post).toHaveBeenLastCalledWith({ type: 'dispose' });
  expect(transports.opened).toHaveLength(2);
  expect(transports.opened[1]!.mode).toBe('main');
  expect(error()).toBeUndefined();
  reply(transports.opened[1]!, { type: 'ready' });
  expect(engine.canEdit()).toBe(true);
});

it('keeps a stroke and a switch in progress when autosave fails in the background', async () => {
  const { engine, error } = await mount();
  const transport = transports.opened[0]!;
  reply(transport, { type: 'ready' });
  engine.send({ type: 'begin', brush: defaultBrush(), samples: [{ x: 1, y: 1, pressure: 1, time: 0 }] });
  reply(transport, { type: 'error', recoverable: false, background: true, message: 'Quota exceeded' });
  expect(error()).toMatchObject({ message: 'Quota exceeded' });
  expect(engine.isDrawing()).toBe(true);

  engine.send({ type: 'end' });
  expect(engine.switchMode('main')).toBe(true);
  reply(transport, { type: 'error', recoverable: false, background: true, message: 'Quota exceeded' });
  expect(engine.switching()).toBe(true);
  reply(transport, { type: 'error', recoverable: false, message: 'Checkpoint failed' });
  expect(engine.switching()).toBe(false);
});

it('reads a displayed color through a correlated request', async () => {
  const { engine } = await mount();
  const transport = transports.opened[0]!;
  reply(transport, { type: 'ready' });
  const picking = engine.pickColor({ x: 12, y: 34 });
  const request = transport.post.mock.calls
    .map(([command]) => command)
    .find((command) => command.type === 'pick-color');
  expect(request).toMatchObject({ type: 'pick-color', point: { x: 12, y: 34 } });
  reply(transport, {
    type: 'picked-color',
    requestId: request!.type === 'pick-color' ? request!.requestId : '',
    result: { ok: true, value: { color: '#102030' } }
  });
  expect((await picking)._unsafeUnwrap()).toEqual({ color: '#102030' });
});

it('uploads a resource set again when its own upload evicts a member that was already resident', async () => {
  const { engine } = await mount();
  const transport = transports.opened[0]!;
  reply(transport, { type: 'ready' });
  const resource = (id: string) => ({
    id,
    width: 1,
    height: 1,
    format: 'r8unorm' as const,
    pixels: new Uint8Array([255])
  });

  const pattern = engine.putResources([resource('pattern')]);
  replyToUpload(transport, 'pattern', []);
  expect(await pattern).toEqual(ok());

  const preset = engine.putResources([resource('tip'), resource('pattern')]);
  await vi.waitFor(() => replyToUpload(transport, 'tip', ['pattern']));
  await vi.waitFor(() => replyToUpload(transport, 'pattern', []));
  expect(await preset).toEqual(ok());
  expect(uploads(transport)).toEqual(['pattern', 'tip', 'pattern']);
});

it('abandons a switch that gets no checkpoint, keeping the engine editable', async () => {
  vi.useFakeTimers();
  try {
    const { engine, error } = await mount();
    const transport = transports.opened[0]!;
    reply(transport, { type: 'ready' });
    expect(engine.switchMode('main')).toBe(true);
    flush();
    expect(engine.canEdit()).toBe(false);

    vi.advanceTimersByTime(60_000);
    flush();
    expect(engine.switching()).toBe(false);
    expect(engine.canEdit()).toBe(true);
    expect(engine.mode()).toBe('worker');
    expect(error()).toMatchObject({ kind: 'engine', code: 'timeout' });
  } finally {
    vi.useRealTimers();
  }
});

it.each(['error', 'timeout'] as const)(
  'completes a switch when the retired engine fails to dispose (%s)',
  async (failure) => {
    vi.useFakeTimers();
    try {
      const { engine } = await mount();
      const first = transports.opened[0]!;
      reply(first, { type: 'ready' });
      engine.switchMode('main');
      flush();
      reply(first, { type: 'checkpointed' });
      expect(first.post).toHaveBeenLastCalledWith({ type: 'dispose' });

      if (failure === 'error') {
        reply(first, { type: 'error', recoverable: false, message: 'Storage closed' });
      } else {
        vi.advanceTimersByTime(60_000);
        flush();
      }

      expect(first.close).toHaveBeenCalledOnce();
      expect(engine.mode()).toBe('main');
      expect(transports.opened).toHaveLength(2);
      reply(transports.opened[1]!, { type: 'ready' });
      expect(engine.canEdit()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  }
);

it('ends a switch whose replacement engine never becomes ready', async () => {
  vi.useFakeTimers();
  try {
    const { engine, error } = await mount();
    const first = transports.opened[0]!;
    reply(first, { type: 'ready' });
    engine.switchMode('main');
    flush();
    reply(first, { type: 'checkpointed' });
    reply(first, { type: 'disposed' });
    expect(transports.opened).toHaveLength(2);
    expect(engine.switching()).toBe(true);

    vi.advanceTimersByTime(60_000);
    flush();
    expect(engine.switching()).toBe(false);
    expect(error()).toMatchObject({ kind: 'engine', code: 'timeout' });
  } finally {
    vi.useRealTimers();
  }
});

it('stays paused when the renderer fails while a preset is restored', async () => {
  const { engine, presets } = await mount();
  const first = transports.opened[0]!;
  reply(first, { type: 'ready' });
  const applying = presets.usePreset(sampledPreset(), 'abr:ink');
  await vi.waitFor(() => expect(uploaded(first)).toBeDefined());
  confirmUpload(first);
  expect(await applying).toEqual(ok());

  // A recovered renderer reports `ready` again, then is lost before the preset's restore settles.
  reply(first, { type: 'ready' });
  expect(engine.ready()).toBe(false);
  reply(first, { type: 'error', recoverable: true, code: 'lost', message: 'Device lost' });
  await new Promise((resolve) => setTimeout(resolve));
  flush();
  expect(engine.ready()).toBe(false);
});

it('refuses to switch during a stroke and saves pending changes when the page is hidden', async () => {
  const { engine } = await mount();
  const transport = transports.opened[0]!;
  reply(transport, { type: 'ready' });
  engine.send({ type: 'begin', brush: defaultBrush(), samples: [{ x: 1, y: 1, pressure: 1, time: 0 }] });
  expect(engine.switchMode('main')).toBe(false);

  reply(transport, stateEvent('unsaved'));
  window.dispatchEvent(new PageTransitionEvent('pagehide'));
  expect(transport.post).toHaveBeenLastCalledWith({ type: 'save' });

  transport.post.mockClear();
  reply(transport, stateEvent('saved'));
  window.dispatchEvent(new PageTransitionEvent('pagehide'));
  expect(transport.post).not.toHaveBeenCalledWith({ type: 'save' });
});

it('ref-counts telemetry subscriptions across owners and re-enables telemetry after engine replacement', async () => {
  const { engine } = await mount();
  const first = transports.opened[0]!;
  const telemetryCommands = (transport: FakeTransport) =>
    transport.post.mock.calls.flatMap(([command]) => (command.type === 'telemetry' ? [command.enabled] : []));

  reply(first, { type: 'ready' });
  expect(telemetryCommands(first)).toEqual([false]);

  const disposeFirst = createRoot((stop) => {
    engine.subscribeTelemetry();
    return stop;
  });
  flush();
  expect(telemetryCommands(first)).toEqual([false, true]);

  const disposeSecond = createRoot((stop) => {
    engine.subscribeTelemetry();
    return stop;
  });
  flush();
  // Adding a second subscriber does not re-send `telemetry: true`.
  expect(telemetryCommands(first)).toEqual([false, true]);

  // Removing one subscriber while another remains active keeps telemetry enabled.
  disposeFirst();
  flush();
  expect(telemetryCommands(first)).toEqual([false, true]);

  // Telemetry events update metrics, paging and debugTiles; state events update folder, missingTiles and transaction.
  reply(first, {
    type: 'telemetry',
    gpuBytes: 4096,
    residentTiles: 3,
    renderMs: 2.5,
    debugTiles: ['0,0'],
    rasterDraws: { preview: 1, committed: 2 }
  });
  reply(first, {
    ...stateEvent('unsaved'),
    folder: { name: 'Art', access: 'granted', writing: false, pending: 0 },
    missingTiles: 2,
    transaction: { opId: 4, kind: 'stroke' }
  });
  expect(engine.metrics()).toEqual({ tiles: 3, gpu: 4096, ms: 2.5 });
  expect(engine.debugTiles()).toEqual(['0,0']);
  expect(engine.paging().rasterDraws).toEqual({ preview: 1, committed: 2 });
  expect(engine.folder()).toEqual({ name: 'Art', access: 'granted', writing: false, pending: 0 });
  expect(engine.missingTiles()).toBe(2);
  expect(engine.transaction()).toEqual({ opId: 4, kind: 'stroke' });

  // Switching to a replacement engine re-sends `telemetry: true` once editable.
  expect(engine.switchMode('main')).toBe(true);
  flush();
  reply(first, { type: 'checkpointed' });
  reply(first, { type: 'disposed' });
  const second = transports.opened[1]!;
  reply(second, { type: 'ready' });
  expect(telemetryCommands(second)).toEqual([true]);

  // Disposing the last subscriber turns telemetry off.
  disposeSecond();
  flush();
  expect(telemetryCommands(second)).toEqual([true, false]);
});

function stateEvent(saveState: Extract<PaintEvent, { type: 'state' }>['saveState']): Extract<PaintEvent, { type: 'state' }> {
  return {
    type: 'state',
    document: createDocument().state(),
    saveState,
    camera: defaultCamera(),
    features: { symmetry: defaultPaintSymmetry() },
    saved: saveState === 'saved'
  };
}

function testReceipt(opId: number, requestId?: string): EditReceipt {
  return { opId, requestId, kind: 'edit', status: 'committed', revision: opId, dirtyLayers: ['layer-1'] };
}

/**
 * Assembles the engine with the UI state that must survive an engine replacement, as the studio does, and waits for
 * the brush state to load, so that the engine becomes ready on its first `ready` event.
 */
async function mount(debug?: Parameters<typeof createPaintEngine>[0]['debug']) {
  let editor!: ReturnType<typeof assemble>;
  dispose = render(() => {
    editor = assemble(debug);
    return (
      <div>
        <Show when={editor.engine.session()} keyed>
          {(session) => (
            <PaintCanvas
              connect={(canvas) => editor.engine.connect(canvas, session.mode)}
              input={{
                camera: defaultCamera,
                size: () => ({ width: 256, height: 256 }),
                brush: editor.tools.brush,
                ready: () => false,
                navigate: () => {},
                send: () => {},
                cursor: () => {}
              }}
              crosshair={false}
            />
          )}
        </Show>
      </div>
    );
  }, document.body);
  flush();
  await editor.tools.loaded;
  return editor;
}

function assemble(debug?: Parameters<typeof createPaintEngine>[0]['debug']) {
  const [error, setError] = createSignal<PaintError>();
  const onSelection = vi.fn<(event: SelectionEvent) => void>();
  const save = vi.fn<(blob: Blob, name: string) => void>();
  const developer = createDeveloperSettings();
  const library = createBrushLibrary({});
  const tools = createBrushTools({ library });
  const engine = createPaintEngine({
    settings: developer,
    onError: setError,
    save,
    debug
  });
  const symmetry = createSymmetry({
    features: engine.features,
    canUpdate: engine.canEdit,
    send: ({ feature, command }) => engine.operate(
      createOperationCommand({ id: documentOperations.feature.id, params: { feature, command } })
    )
  });
  const uploads = createPresetUploads({
    resources: library.resources,
    upload: engine.putResources,
    canChange: () => engine.canEdit() && !engine.isDrawing(),
    select: tools.selectPreset,
    inUse: tools.presets,
    onUnavailable: (preset) => tools.abandonPreset(preset.id),
    loaded: tools.loaded
  });
  engine.events.on('selection', onSelection);
  engine.onPrepare(uploads.restore);
  const presets = createAbrPresets({
    library,
    choose: (preset) => uploads.choose(preset, tools.slot()),
    canChange: () => engine.canEdit() && !engine.isDrawing() && !uploads.isBusy()
  });
  const shortcuts = createOperatorDispatcher(
    undefined,
    createOperatorRegistry([
      defineOperator({ id: 'color.swap', label: 'Swap colors', run: () => tools.swapColors() }),
      defineOperator({ id: 'color.reset', label: 'Reset colors', run: () => tools.resetColors() })
    ])
  );
  createPaintShortcuts({
    closePanel: () => false,
    operators: shortcuts
  });
  return {
    engine,
    tools,
    library,
    symmetry,
    presets,
    developer,
    error,
    onSelection,
    save,
    clearError: () => setError(undefined)
  };
}

function reply(transport: FakeTransport, event: PaintEvent) {
  transport.handlers.message(event);
  flush();
}

function uploaded(transport: FakeTransport) {
  return transport.post.mock.calls.map(([command]) => command).find((command) => command.type === 'brush-resources');
}

function uploads(transport: FakeTransport) {
  return transport.post.mock.calls.flatMap(([command]) =>
    command.type === 'brush-resources' && command.action === 'put' ? [command.resource.id] : []
  );
}

/** Acknowledges the latest upload, which must be `id`, reporting `evicted` as removed from the engine cache. */
function replyToUpload(transport: FakeTransport, id: string, evicted: string[]) {
  const request = transport.post.mock.calls
    .map(([command]) => command)
    .findLast((command) => command.type === 'brush-resources');
  if (request?.type !== 'brush-resources' || request.action !== 'put' || request.resource.id !== id) {
    throw new Error(`Expected an upload of ${id}`);
  }

  reply(transport, {
    type: 'brush-resources',
    requestId: request.requestId,
    result: { ok: true, value: { evicted, stats: { bytes: 1, entries: 1, pinnedBytes: 0 } } }
  });
}

function confirmUpload(transport: FakeTransport) {
  const request = uploaded(transport);
  if (!request || request.type !== 'brush-resources') {
    throw new Error('Expected tip upload');
  }

  reply(transport, {
    type: 'brush-resources',
    requestId: request.requestId,
    result: { ok: true, value: { evicted: [], stats: { bytes: 1, entries: 1, pinnedBytes: 0 } } }
  });
}

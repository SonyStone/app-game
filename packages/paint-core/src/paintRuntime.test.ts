import { newAdjustmentSettings, type AdjustmentSettings } from './adjustments';
import { layerThumbnailObserver } from './composition/layerThumbnailObserver';
import { readFile } from 'node:fs/promises';
import { readPsd, readPsdSource, type PsdNewDocumentContext } from '@app-game/psd';
import { createBrushResources } from '@app-game/abr-paint/resources';
import { gpuError } from '@app-game/solid-gpu/errors';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRendererDouble } from '../tests/fixtures/rendererDouble';
import { defaultBrush } from './brush';
import { defaultCamera } from './camera';
import type { BrushEngine, PaintModules, PaintRenderer, PaintStorage } from './composition/contracts';
import { defineDocumentEdit, type DocumentEdit } from './composition/documentEdit';
import type { DocumentFeature } from './composition/documentFeature';
import { createMemoryStorage } from './composition/memoryStorage';
import { symmetryFeature } from './composition/symmetryFeature';
import { createDocument, type Layer, type TileChange } from './document';
import type { IntentReplayHooks } from './intentLog/replay';
import type { DocumentOperation } from './operations/documentOperations';
import { createPaintRuntime } from './paintRuntime';
import { encodePaintInput, encodeRecordedPaintInput, type EditMilestone, type PaintConnectionEvent, type PaintEvent, type PaintRuntimeCommand } from './protocol';
import { systemClock } from './runtime/context';
import { polygonSelection, selectionBounds, type SelectionMask } from './selectionMask';
import { encodeDocument, snapshotDocument } from './storage';
import { defaultPaintSymmetry } from './symmetry';
import { documentHash } from './tileHash';
import type { LayerEffect } from './layerEffects';
import { TILE_BYTES, unpackTile, type TileData } from './tilePixels';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([undefined, 21])('refuses invalid operation parameters without losing generation %s', async (generation) => {
  const session = await start({ generation });
  const { document, events, send, waitFor } = session;
  const opacity = (value: number) => ({
    id: 'layer.setOpacity', params: { id: document.activeId, opacity: value }
  } as const);
  send({ type: 'operation', requestId: 'invalid', operation: opacity(-1) });
  send({ type: 'operation', requestId: 'valid', operation: opacity(0.5) });
  await waitFor(() => events.some((event) => event.type === 'operated' && event.requestId === 'valid'));
  expect(events.filter((event) => event.type === 'operated')).toMatchObject([
    { requestId: 'invalid', result: { value: { status: 'refused', code: 'invalid-params' } } },
    { requestId: 'valid', result: { value: { status: 'committed' } } }
  ]);
  expect(document.activeNode.opacity).toBe(0.5);
  expect(events.filter(({ type }) => type === 'error')).toEqual([]);
  await stop(session);
});

it('reports cancellation when Undo interrupts the first stroke with no history', async () => {
  const session = await start({ generation: 21, engine: pixelStroke() });
  const { send, waitFor, events } = session;
  send(beginPixelStroke());
  send({ type: 'operation', requestId: 'undo', operation: { id: 'history.undo' } });
  await waitFor(() => events.some((event) => event.type === 'operated'));
  expect(events.find((event) => event.type === 'operated')).toMatchObject({
    requestId: 'undo', result: { value: { status: 'rolled-back', canceledModal: true } }
  });
  expect(receiptsFrom(events)).toMatchObject([{ kind: 'stroke', status: 'rolled-back', reason: 'undo' }]);
  await stop(session);
});

it('autosaves deleted pixels even if the renderer fails to restore the committed selection', async () => {
  const outline = defineDocumentEdit({
    id: 'outline', modal: 'selection-outline', parse: () => undefined,
    async run() {
      return { changes: [], selection: polygonSelection([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 5 }]) };
    }
  });
  const openStorage = createMemoryStorage();
  const session = await start({ generation: 21, engine: pixelStroke(), edits: [outline], openStorage });
  const { send, waitFor, events, storage, renderer, document } = session;
  send(beginPixelStroke());
  send({ type: 'end' });
  await waitFor(() => storage.save.mock.calls.length > 0);
  send({ type: 'edit', edit: 'outline', command: undefined, requestId: 'outline' });
  await waitFor(() => events.some((event) => event.type === 'edited'));
  storage.save.mockClear();

  renderer.restore.mockImplementationOnce(() => {
    throw new Error('Restore failed after delete.');
  });
  send({ type: 'operation', requestId: 'delete', operation: {
    id: 'selection.pixels', params: { action: 'delete', layerId: document.activeId, layerRevision: document.layerRevision }
  } });
  await waitFor(() => events.some((event) => event.type === 'error' && event.message === 'Restore failed after delete.'));
  expect(events.find((event) => event.type === 'operated')).toMatchObject({
    requestId: 'delete', result: { value: { status: 'committed' } }
  });
  await vi.advanceTimersByTimeAsync(10000);
  expect(storage.save).toHaveBeenCalledOnce();

  // Reopen before shutdown can write a final checkpoint. Only the selected pixels should be gone.
  const reopened = await start({ openStorage });
  const tile = reopened.document.active.tiles.get('0,0')!;
  const pixels = unpackTile(tile instanceof Uint8Array ? tile : await reopened.storage.read(tile));
  expect(pixels[3]).toBe(0);
  expect(pixels[10 * 4 + 3]).toBe(255);
  await stop(reopened);
  await stop(session);
});

it('settles document operations against real previews, history, targets and receipts', async () => {
  const outline = defineDocumentEdit({
    id: 'outline',
    modal: 'selection-outline',
    parse: () => undefined,
    async run() {
      return { changes: [], selection: polygonSelection([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 5 }]) };
    }
  });
  const session = await start({ edits: [
    { ...receiptPreview(), id: 'transform', modal: 'transform' },
    { ...receiptPreview(), modal: 'localUndo' },
    outline
  ] });
  const { document, events, renderer, send, waitFor } = session;
  const id = document.activeId;
  const undo = { id: 'history.undo' } as const;
  const opacity = (opacity: number) => ({ id: 'layer.setOpacity', params: { id, opacity } }) as const;

  async function operate(requestId: string, operation: DocumentOperation) {
    send({ type: 'operation', requestId, operation });
    const reply = () => events.find((event): event is Extract<PaintEvent, { type: 'operated' }> =>
      event.type === 'operated' && event.requestId === requestId);
    await waitFor(() => reply() !== undefined);
    return reply()?.result.value;
  }

  send({ type: 'edit', edit: 'transform', command: 'floating', requestId: 'begin-transform' });
  await waitFor(() => events.some((event) => event.type === 'edited' && event.requestId === 'begin-transform'));
  send({ type: 'edit', edit: 'outline', command: undefined, requestId: 'outline' });
  await waitFor(() => events.some((event) => event.type === 'edited' && event.requestId === 'outline' && event.result.ok));
  expect(await operate('blocked', opacity(0.5))).toMatchObject({ status: 'refused', code: 'modal' });
  expect(await operate('cancel-preview', undo)).toMatchObject({ status: 'rolled-back', canceledModal: true });
  expect(receiptsFrom(events)).toContainEqual(expect.objectContaining({
    requestId: 'cancel-preview', status: 'rolled-back', revision: document.revision
  }));
  expect(document.state().canUndo).toBe(false);

  send({ type: 'edit', edit: 'receipt-preview', command: 'tile', requestId: 'preview' });
  await waitFor(() => events.some((event) => event.type === 'edited' && event.requestId === 'preview'));
  expect(await operate('same-flags', {
    id: 'layer.action', params: { type: 'update', id, patch: { alphaLock: false, clipping: false } }
  })).toMatchObject({ status: 'noop' });
  expect(document.state().canUndo).toBe(false);
  expect(receiptsFrom(events)).toHaveLength(1);
  expect(await operate('close-unchanged-preview', undo)).toMatchObject({ status: 'rolled-back', canceledModal: true });

  expect(await operate('same', opacity(1))).toMatchObject({ status: 'noop' });
  expect(await operate('invalid-params', opacity(-1))).toMatchObject({ status: 'refused', code: 'invalid-params' });
  for (const params of [
    { type: 'delete', id: 'deleted' }, { type: 'duplicate', id: 'deleted' }, { type: 'select', id: 'deleted' }
  ] as const) {
    expect(await operate(params.type, { id: 'layer.action', params })).toMatchObject({
      status: 'refused', code: 'missing-target'
    });
  }

  const before = document.revision;
  expect(await operate('rejected-patch', {
    id: 'layer.action', params: { type: 'update', id, patch: { opacity: 0.5, blend: 'pass-through' } }
  })).toMatchObject({ status: 'rolled-back' });
  expect(document.revision).toBe(before);
  await waitFor(() => receiptsFrom(events).some(({ requestId }) => requestId === 'rejected-patch'));
  expect(receiptsFrom(events)).toContainEqual(expect.objectContaining({
    requestId: 'rejected-patch', status: 'rejected', revision: before
  }));
  expect(events.filter(({ type }) => type === 'error')).toEqual([]);

  renderer.prepareOverview.mockRejectedValueOnce(new Error('Overview failed after commit.'));
  expect(await operate('post-commit-error', opacity(0.5))).toMatchObject({ status: 'committed' });
  await waitFor(() => events.some((event) => event.type === 'error' && event.message === 'Overview failed after commit.'));
  expect(receiptsFrom(events)).toContainEqual(expect.objectContaining({
    requestId: 'post-commit-error', status: 'committed', revision: document.revision
  }));
  expect(document.activeNode.opacity).toBe(0.5);
  const redo = { id: 'history.redo' } as const;
  expect(await operate('undo-opacity', undo)).toEqual({ status: 'committed' });
  expect(document.activeNode.opacity).toBe(1);
  expect(await operate('redo-opacity', redo)).toEqual({ status: 'committed' });
  expect(document.activeNode.opacity).toBe(0.5);
  expect(await operate('empty-redo', redo)).toEqual({ status: 'noop', reason: 'Nothing to redo.' });
  expect(receiptsFrom(events)).toContainEqual(expect.objectContaining({
    requestId: 'redo-opacity', status: 'committed', revision: document.revision
  }));
  expect(receiptsFrom(events).filter(({ requestId }) =>
    ['blocked', 'same', 'invalid-params', 'delete', 'duplicate', 'select'].includes(requestId ?? '')
  )).toEqual([]);
  await stop(session);
});

it('settles an ordered debug probe after the new frame, observers and checkpoint complete', async () => {
  let finishObservers!: () => void;
  const observersIdle = new Promise<void>((resolve) => { finishObservers = resolve; });
  const { runtime, events, renderer, storage, waitFor } = await start({
    debugBridge: true,
    observers: [{
      id: 'layer-thumbnails',
      open: () => ({
        receive() {},
        changed() {},
        dispose() {},
        whenIdle: () => observersIdle
      })
    }]
  });
  let finishSave!: () => void;
  storage.save.mockImplementationOnce(() => new Promise<void>((resolve) => { finishSave = resolve; }));
  const reply = (requestId: string) =>
    events.find((event) => event.type === 'debug-probed' && event.requestId === requestId);

  const before = renderer.render.mock.calls.length;
  runtime.send({ type: 'layer', action: { type: 'add' } });
  runtime.send({ type: 'debug-probe', requestId: 'settled', probe: { kind: 'settle', persisted: true } });
  runtime.send({ type: 'debug-probe', requestId: 'hashes', probe: { kind: 'layer-tile-hashes' } });
  await waitFor(() => events.some((event) => event.type === 'debug-progress' && event.phase === 'observers'));
  expect(renderer.render.mock.calls.length).toBeGreaterThan(before);
  expect(reply('settled')).toBeUndefined();
  expect(reply('hashes')).toBeUndefined();
  expect(storage.save).not.toHaveBeenCalled();
  finishObservers();

  await waitFor(() => storage.save.mock.calls.length === 1);
  expect(reply('settled')).toBeUndefined();
  finishSave();
  await waitFor(() => reply('hashes') !== undefined);
  expect(reply('settled')).toMatchObject({
    result: { ok: true, value: { kind: 'settle', drawing: false, pendingSaves: 0 } }
  });
  expect(reply('hashes')).toMatchObject({ result: { ok: true, value: { hashes: { 'layer-1': {} } } } });
  const hashes = reply('hashes');
  if (hashes?.type === 'debug-probed' && hashes.result.ok && hashes.result.value.kind === 'layer-tile-hashes') {
    expect(Object.keys(hashes.result.value.hashes)).toHaveLength(2);
  }
});

it('persists navigation in the view record without a full checkpoint', async () => {
  const { runtime, storage, waitFor } = await start();
  const camera = { ...defaultCamera(), x: 120, zoom: 2 };

  runtime.send({ type: 'view', camera, size: { width: 256, height: 256 }, dpr: 1 });
  await vi.advanceTimersByTimeAsync(400);

  await waitFor(() => storage.saveView.mock.calls.length === 1);
  expect(storage.saveView).toHaveBeenCalledWith(camera);
  expect(storage.save).not.toHaveBeenCalled();
});

it('redraws an immediate same-camera view update without saving the camera again', async () => {
  const { runtime, renderer, storage, waitFor } = await start();
  const camera = { ...defaultCamera(), x: 120, zoom: 2 };
  runtime.send({ type: 'view', camera, size: { width: 256, height: 256 }, dpr: 1 });
  await waitFor(() => storage.saveView.mock.calls.length === 1);

  const size = { width: 320, height: 256 };
  runtime.send({ type: 'view', camera: { ...camera }, size, dpr: 2 });
  await waitFor(() => renderer.render.mock.lastCall?.[2] === size);
  await vi.advanceTimersByTimeAsync(400);

  expect(renderer.render.mock.lastCall?.slice(1, 4)).toEqual([camera, size, 2]);
  expect(storage.saveView).toHaveBeenCalledExactlyOnceWith(camera);
});

it.each(['debounced', 'in flight'])('waits for a %s camera save during persisted settlement', async (phase) => {
  const { runtime, storage, events, waitFor } = await start({ debugBridge: true });
  const camera = { ...defaultCamera(), x: 120, zoom: 2 };
  const originalSaveView = storage.saveView.getMockImplementation()!;
  let finishViewWrite!: () => void;
  const viewWrite = new Promise<void>((resolve) => { finishViewWrite = resolve; });
  storage.saveView.mockImplementationOnce(async (next) => {
    await viewWrite;
    await originalSaveView(next);
  });
  const reply = () => events.find((event) => event.type === 'debug-probed');

  runtime.send({ type: 'view', camera, size: { width: 256, height: 256 }, dpr: 1 });
  if (phase === 'in flight') {
    await vi.advanceTimersByTimeAsync(300);
    expect(storage.saveView).toHaveBeenCalledWith(camera);
  }

  runtime.send({ type: 'debug-probe', requestId: 'settled', probe: { kind: 'settle', persisted: true } });
  await vi.advanceTimersByTimeAsync(25);
  expect(storage.saveView).toHaveBeenCalledExactlyOnceWith(camera);
  expect(reply()).toBeUndefined();
  finishViewWrite();
  await waitFor(() => reply() !== undefined);
  expect(reply()).toMatchObject({ result: { ok: true } });
  expect((await storage.load())?.camera).toEqual(camera);

  await vi.advanceTimersByTimeAsync(300);
  expect(storage.saveView).toHaveBeenCalledTimes(1);
  expect(storage.save).not.toHaveBeenCalled();
});

it('releases the command queue when a debug probe waits too long for an observer', async () => {
  const whenIdle = vi.fn()
    .mockImplementationOnce(() => new Promise<void>(() => {}))
    .mockResolvedValue(undefined);
  const { runtime, events, waitFor } = await start({
    debugBridge: true,
    observers: [{
      id: 'layer-thumbnails',
      open: () => ({ receive() {}, changed() {}, dispose() {}, whenIdle })
    }]
  });
  const reply = (requestId: string) =>
    events.find((event) => event.type === 'debug-probed' && event.requestId === requestId);
  runtime.send({ type: 'debug-probe', requestId: 'hung', probe: { kind: 'settle', persisted: false } });
  await waitFor(() => whenIdle.mock.calls.length === 1);
  runtime.send({ type: 'debug-probe', requestId: 'next', probe: { kind: 'settle', persisted: false } });
  await vi.advanceTimersByTimeAsync(15_000);
  expect(reply('hung')).toMatchObject({
    result: { ok: false, error: expect.stringContaining('waiting for document observers') }
  });
  expect(reply('next')).toMatchObject({ result: { ok: true } });
});

it('releases the command queue when a GPU fault never reports', async () => {
  const { runtime, events, renderer, waitFor } = await start({ debugBridge: true });
  const injectGpuFault = vi.fn(async () => {});
  renderer.injectGpuFault = injectGpuFault;
  runtime.send({ type: 'debug-probe', requestId: 'fault', probe: { kind: 'inject-fault', fault: 'device-lost' } });
  await waitFor(() => injectGpuFault.mock.calls.length === 1);
  runtime.send({ type: 'debug-probe', requestId: 'hash', probe: { kind: 'document-hash' } });
  await vi.advanceTimersByTimeAsync(15_000);
  expect(events.filter((event) => event.type === 'debug-probed')).toMatchObject([
    { requestId: 'fault', result: { ok: false, error: expect.stringContaining('waiting for the GPU fault report') } },
    { requestId: 'hash', result: { ok: true } }
  ]);
});

it('adds an adjustment, shows settings being dragged without recording them, and commits them as one step', async () => {
  const { runtime, renderer, document, waitFor } = await start();
  const curves = (middle: number) => {
    const settings = newAdjustmentSettings('curves') as Extract<AdjustmentSettings, { kind: 'curves' }>;
    settings.curves[0] = [[0, 0], [128, middle], [255, 255]];
    return settings;
  };
  /** The middle gray of the adjustment in the last frame. */
  const shown = () => (vi.mocked(renderer.render).mock.calls.at(-1)![0] as Layer[]).at(-1)!.adjustment?.ramp[128 * 4];
  runtime.send({ type: 'layer', action: { type: 'add-adjustment', settings: curves(100) } });
  await waitFor(() => shown() === 100);
  const { id } = document.nodes.at(-1)!;
  const { revision } = document;

  runtime.send({ type: 'operation', operation: { id: 'layer.previewAdjustment', params: { id, settings: curves(50) } }, requestId: 'preview' });
  await waitFor(() => shown() === 50);
  runtime.send({ type: 'operation', operation: { id: 'layer.previewAdjustment', params: { id } }, requestId: 'back' });
  await waitFor(() => shown() === 100);
  expect(document.revision).toBe(revision);

  runtime.send({ type: 'operation', operation: { id: 'layer.previewAdjustment', params: { id, settings: curves(60) } }, requestId: 'again' });
  runtime.send({ type: 'layer', action: { type: 'adjust', id, settings: curves(60) } });
  await waitFor(() => (document.nodes.at(-1) as Layer).adjustment!.ramp[128 * 4] === 60);
  runtime.send({ type: 'undo' });
  await waitFor(() => shown() === 100);
});

it('blends in linear light as the document says, and saves the setting with it', async () => {
  const { runtime, renderer, document, storage, waitFor } = await start();
  // A new document blends in linear light; the renderer, which starts in encoded sRGB, follows it.
  expect(renderer.setLinearBlending).toHaveBeenLastCalledWith(true);

  runtime.send({ type: 'blending', linear: false });
  await waitFor(() => !document.linearBlending());
  expect(renderer.setLinearBlending).toHaveBeenLastCalledWith(false);
  await vi.advanceTimersByTimeAsync(400);
  await waitFor(() => storage.save.mock.calls.length > 0);
  expect(storage.save.mock.calls.at(-1)![0]).toMatchObject({ blending: 'classic' });
});

it.each([false, true])(
  'exports complete PSDs with persistent creation and fresh save facts, linear=%s',
  async (linear) => {
    const profile = new Uint8Array(await readFile(new URL('./assets/sRGB.icc', import.meta.url)));
    const fetchProfile = vi.fn(async () => new Response(profile));
    vi.stubGlobal('fetch', fetchProfile);
    const { runtime, document, events, waitFor } = await start();
    document.setLinearBlending(linear);
    const paper = document.active.id;
    const pixels = new Uint8Array(TILE_BYTES);
    pixels.set([64, 32, 16, 128]);
    document.commit([{ layerId: paper, key: '-1,0', before: undefined, after: pixels }]);
    document.changeLayer({ type: 'add' });
    document.changeLayer({ type: 'update', id: document.active.id, patch: { visible: false } });
    const identity = document.psdIdentity();
    const region = { left: -256, top: 0, width: 2, height: 1 };
    const downloads = () =>
      events.filter((event): event is Extract<PaintEvent, { type: 'download' }> => event.type === 'download');
    const captured: PsdNewDocumentContext[] = [];
    const psd = await import('@app-game/psd');
    const originalWrite = psd.writePsd;
    const writer = vi.spyOn(psd, 'writePsd').mockImplementation(async (document, composite, context) => {
      expect(context).toBeDefined();
      captured.push(structuredClone(context!));
      return originalWrite(document, composite, context);
    });
    try {
      runtime.send({ type: 'psd', name: 'folder/my painting.PSD', region, requestId: 'first' });
      await waitFor(() => downloads().length === 1);
      await vi.advanceTimersByTimeAsync(2000);
      runtime.send({ type: 'psd', name: 'my painting.psb', region, requestId: 'second' });
      await waitFor(() => downloads().length === 2);
      expect(downloads().map((event) => event.name)).toEqual(['folder/my painting.PSD', 'my painting.psb']);
      expect(captured).toHaveLength(4);
      expect(captured[1]).toEqual(captured[0]);
      expect(captured[3]).toEqual(captured[2]);
      const first = captured[0]!,
        second = captured[2]!;
      expect(first.creation).toEqual(identity.creation);
      expect(second.creation).toEqual(first.creation);
      expect(second.layerIds).toEqual(first.layerIds);
      expect(second.layerTimes).toEqual(first.layerTimes);
      expect(second.save.instanceId).not.toBe(first.save.instanceId);
      expect(second.save.documentId).not.toBe(first.save.documentId);
      expect(Date.parse(second.save.saveTime)).toBeGreaterThan(Date.parse(first.save.saveTime));
      expect(first.save).toMatchObject({ basename: 'my painting', softwareAgent: 'Paint', linearBlending: linear });
      expect(first.save.exifTime).toBe(first.save.saveTime.slice(0, 19).replaceAll('-', ':').replace('T', ' '));
      expect(first.profile).toEqual(profile);
      expect(new DataView(first.profile.buffer).getUint32(64)).toBe(0);
      expect(first.document.compositor).toEqual({
        engine: 'compCore',
        gpu: 'off',
        threads: 'off',
        gpuSupport: 'supported'
      });
      const bytes = new Uint8Array(await downloads()[0]!.blob.arrayBuffer());
      const source = await readPsdSource(bytes);
      expect(source.layers.map((layer) => layer.layerId)).toEqual(
        document.layers.map((layer) => identity.layers[layer.id]!.id)
      );
      const xmp = new TextDecoder().decode(source.xmp!);
      expect(xmp).toContain('created');
      expect(xmp).toContain('saved');
      expect(xmp).toContain(first.creation.originalDocumentId);
      expect(xmp).toContain('Paint');
      expect(xmp).not.toContain('Adobe Photoshop');
      const decoded = await readPsd(bytes);
      expect(decoded.layers).toHaveLength(2);
      expect(decoded.layers[0]!.pixels).toEqual(new Uint8Array([128, 64, 32, 128]));
      expect(decoded.layers[1]).toMatchObject({ width: 0, height: 0, visible: false });
      expect(fetchProfile).toHaveBeenCalledTimes(2);
    } finally {
      writer.mockRestore();
    }
  }
);

it('restores creation facts and allocated layer IDs when a drawing engine reopens its checkpoint', async () => {
  const openStorage = createMemoryStorage();
  const first = await start({ openStorage });
  first.document.changeLayer({ type: 'add' });
  const identity = first.document.psdIdentity();
  await stop(first);
  const second = await start({ openStorage });
  expect(second.document.psdIdentity()).toEqual(identity);
  await stop(second);
});

it('refuses a PSD download when the profile asset cannot be loaded', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('', { status: 404 }))
  );
  const { runtime, events, waitFor } = await start();
  runtime.send({ type: 'psd', region: { left: 0, top: 0, width: 1, height: 1 } });
  await waitFor(() => events.some((event) => event.type === 'error'));
  expect(events.find((event) => event.type === 'error')).toMatchObject({
    message: 'Cannot load the document sRGB profile.'
  });
  expect(events.some((event) => event.type === 'download')).toBe(false);
});

it('keeps GPU tile caches for layer selection and property changes, releasing only deleted layers', async () => {
  const { runtime, renderer, document, waitFor } = await start();
  const layer = document.layers[0]!;
  runtime.send({ type: 'layer', action: { type: 'add' } });
  await waitFor(() => renderer.recomposite.mock.calls.length === 1);
  const added = document.active;

  runtime.send({ type: 'layer', action: { type: 'select', id: layer.id } });
  runtime.send({ type: 'layer', action: { type: 'update', id: layer.id, patch: { opacity: 0.5 } } });
  runtime.send({ type: 'layer', action: { type: 'move', id: layer.id, direction: 1 } });
  runtime.send({ type: 'layer', action: { type: 'delete', id: added.id } });
  await waitFor(() => renderer.recomposite.mock.calls.length === 4);

  expect(renderer.reset).not.toHaveBeenCalled();
  expect(renderer.releaseLayer.mock.calls).toEqual([[added.id]]);
  // Selection prepares nothing; every other action refreshes coverage once. The first call is renderer start.
  expect(renderer.prepareOverview).toHaveBeenCalledTimes(5);
});

it('merges a layer down from its pixels, reloading only the merged tiles, and refuses hidden layers', async () => {
  const { runtime, renderer, document, events, storage, waitFor } = await start();
  const lower = document.active.id;
  const red = new Uint8Array(TILE_BYTES);
  for (let index = 0; index < TILE_BYTES; index += 4) red.set([255, 0, 0, 255], index);
  document.changeLayer({ type: 'add' });
  const upper = document.active.id;
  document.commit([{ layerId: upper, key: '2,3', before: undefined, after: red }]);
  document.changeLayer({ type: 'update', id: upper, patch: { blend: 'normal', opacity: 0.5 } });

  document.changeLayer({ type: 'update', id: lower, patch: { visible: false } });
  runtime.send({ type: 'layer', action: { type: 'merge-down', id: upper } });
  await waitFor(() => events.some((event) => event.type === 'error'));
  expect(events.find((event) => event.type === 'error')).toMatchObject({
    message: 'Show both layers before merging them.'
  });
  expect(document.layers).toHaveLength(2);

  document.changeLayer({ type: 'update', id: lower, patch: { visible: true } });
  runtime.send({ type: 'layer', action: { type: 'merge-down', id: upper } });
  await waitFor(() => document.layers.length === 1);
  // Autosave may already have moved the merged tile to storage.
  const merged = document.active.tiles.get('2,3')!;
  const pixels = unpackTile(merged instanceof Uint8Array ? merged : await storage.read(merged));
  // Blended in linear light, as documents do by default: half of red over nothing stays red at half alpha.
  expect([...pixels.subarray(0, 4)]).toEqual([127, 0, 0, 128]);
  expect(renderer.releaseLayer).toHaveBeenCalledWith(upper);
  expect(renderer.restore.mock.calls.at(-1)![0]).toEqual([
    { layerId: lower, key: '2,3', before: undefined, after: undefined }
  ]);
});

it.each([1, 0])('merges a layer at opacity %s into its translucent clipping base, which keeps its opacity', async (opacity) => {
  const { runtime, document, storage, waitFor } = await start();
  const filled = (rgba: number[]) => Uint8Array.from({ length: TILE_BYTES }, (_, index) => rgba[index % 4]!);
  const base = document.active.id;
  document.commit([{ layerId: base, key: '0,0', before: undefined, after: filled([0, 0, 128, 128]) }]);
  document.changeLayer({ type: 'update', id: base, patch: { opacity: 0.5 } });
  document.changeLayer({ type: 'add' });
  const clipped = document.active.id;
  document.commit([{ layerId: clipped, key: '0,0', before: undefined, after: filled([255, 0, 0, 255]) }]);
  document.changeLayer({ type: 'update', id: clipped, patch: { clipping: true, opacity } });

  runtime.send({ type: 'layer', action: { type: 'merge-down', id: clipped } });
  await waitFor(() => document.layers.length === 1);

  expect(document.active).toMatchObject({ id: base, opacity: 0.5 });
  const merged = document.active.tiles.get('0,0')!;
  const pixels = unpackTile(merged instanceof Uint8Array ? merged : await storage.read(merged));
  expect([...pixels.subarray(0, 4)]).toEqual(opacity ? [128, 0, 0, 128] : [0, 0, 128, 128]);
});

it('covers the effects of a drawing after a change, redraws where they paint, and settles with them done', async () => {
  const { runtime, renderer, document, events, waitFor } = await start({ debugBridge: true });
  const id = document.active.id;
  document.replace([{ ...document.active, effects: [shadowEffect] }], id);
  document.commit([{ layerId: id, key: '0,0', before: undefined, after: new Uint8Array(TILE_BYTES).fill(255) }]);
  runtime.send({ type: 'layer', action: { type: 'update', id, patch: { name: 'Styled' } } });
  runtime.send({ type: 'debug-probe', requestId: 'settled', probe: { kind: 'settle', persisted: false } });
  await waitFor(() => events.some((event) => event.type === 'debug-probed'));

  expect([...document.effectCoverage.get(id)![0]!.tiles.keys()].sort()).toEqual(['0,0', '0,1'].sort());
  expect(renderer.refreshTiles).toHaveBeenCalled();
  expect(document.layers[0]!.group?.coats).toHaveLength(1);
});

it('previews effects without changing the drawing, and orders and compares the ones it is given', async () => {
  const { runtime, renderer, document, events, waitFor } = await start({ debugBridge: true });
  const id = document.active.id;
  document.commit([{ layerId: id, key: '0,0', before: undefined, after: new Uint8Array(TILE_BYTES).fill(255) }]);
  const settled = async (requestId: string) => {
    runtime.send({ type: 'debug-probe', requestId, probe: { kind: 'settle', persisted: false } });
    await waitFor(() => events.some((event) => event.type === 'debug-probed' && event.requestId === requestId));
  };
  const rows = () => {
    const shown = renderer.render.mock.lastCall![0] as typeof document.layers;
    const coat = shown[0]!.group?.coats?.[0];
    return coat && [...coat.coverage.tiles.keys()].map((key) => Number(key.split(',')[1])).sort();
  };
  const stroke = { ...strokeEffect };
  runtime.send({ type: 'layer', action: { type: 'update', id, patch: { effects: [stroke, shadowEffect] } } });
  await settled('added');
  expect(document.active.effects!.map(({ kind }) => kind)).toEqual(['dropShadow', 'stroke']);
  expect(rows()).toEqual([0, 1]);

  const revision = document.revision;
  const far = { ...shadowEffect, distance: 300 };
  const preview = (effects?: LayerEffect[]) =>
    runtime.send({ type: 'operation', requestId: 'preview', operation: { id: 'layer.previewEffects', params: { id, effects } } });
  preview([far, stroke]);
  await settled('previewed');
  expect(rows()).toEqual([1, 2]);
  expect(document.revision).toBe(revision);

  preview();
  await settled('cancelled');
  expect(rows()).toEqual([0, 1]);

  // The same effects in another order change nothing; one switched off stays and does not show.
  runtime.send({ type: 'layer', action: { type: 'update', id, patch: { effects: [stroke, shadowEffect] } } });
  await settled('same');
  expect(document.revision).toBe(revision);
  const off = [{ ...shadowEffect, hidden: true as const }, stroke];
  runtime.send({ type: 'layer', action: { type: 'update', id, patch: { effects: off } } });
  await settled('off');
  expect(document.layers[0]!.group!.coats!.map(({ effect }) => effect.kind)).toEqual(['stroke']);
  document.undo();
  expect(document.active.effects![0]).not.toHaveProperty('hidden');
});

it('merges layer effects into the pixels', async () => {
  const { runtime, document, storage, waitFor } = await start();
  const lower = document.active.id;
  document.changeLayer({ type: 'add' });
  const upper = document.active.id;
  document.replace([document.node(lower)!, { ...document.active, effects: [shadowEffect] }], upper);
  document.commit([{ layerId: upper, key: '0,0', before: undefined, after: new Uint8Array(TILE_BYTES).fill(255) }]);

  runtime.send({ type: 'layer', action: { type: 'merge-down', id: upper } });
  await waitFor(() => document.layers.length === 1);

  const [merged] = document.nodes;
  expect(merged!.effects).toBeUndefined();
  const tile = document.active.tiles.get('0,1')!;
  const pixels = unpackTile(tile instanceof Uint8Array ? tile : await storage.read(tile));
  expect([...pixels.subarray(5 * 1024, 5 * 1024 + 4)]).toEqual([0, 0, 0, 128]);
  expect([...pixels.subarray(30 * 1024, 30 * 1024 + 4)]).toEqual([0, 0, 0, 0]);
});

it('applies document feature commands and keeps the data of features it does not have', async () => {
  const openStorage = createMemoryStorage();
  const mandala = { ...defaultPaintSymmetry(), mode: 'mandala' as const, segments: 6, x: 40 };
  const reported = (events: PaintEvent[]) => events.findLast((event) => event.type === 'state')?.features;

  const first = await start({ features: [symmetryFeature], openStorage });
  expect(reported(first.events)).toEqual({ symmetry: defaultPaintSymmetry() });
  first.runtime.send(symmetryFeature.command(mandala));
  await first.waitFor(() => symmetryFeature.read(reported(first.events))?.mode === 'mandala');
  await stop(first);

  // A build without the feature neither reports nor changes the feature's data, and refuses its commands.
  const second = await start({ features: [], openStorage });
  expect(reported(second.events)).toEqual({});
  second.runtime.send({ type: 'feature', feature: 'symmetry', command: mandala });
  await second.waitFor(() => second.events.some((event) => event.type === 'error'));
  second.runtime.send({ type: 'save' });
  await second.waitFor(() => second.storage.save.mock.calls.length === 1);
  expect(second.storage.save.mock.calls[0]![0].features).toEqual({ symmetry: mandala });
  await stop(second);

  const third = await start({ features: [symmetryFeature], openStorage });
  expect(symmetryFeature.read(reported(third.events))).toEqual(mandala);
});

it('commits a module edit as one undo step and leaves the document unchanged when the edit fails', async () => {
  const paint = defineDocumentEdit({
    id: 'paint-tile',
    parse: (input: unknown) => {
      if (input !== 'ok' && input !== 'fail') throw new Error('Unknown payload.');
      return input;
    },
    async run({ active, readTile }, command) {
      if (command === 'fail') throw new Error('Nothing to fill here.');
      const before = active!.tiles.get('0,0');
      expect(before === undefined || (await readTile(before)).length === TILE_BYTES).toBe(true);
      return { changes: [{ layerId: active!.id, key: '0,0', before, after: new Uint8Array(TILE_BYTES).fill(255) }] };
    }
  });
  const { runtime, document, events, storage, waitFor } = await start({ edits: [paint] });
  runtime.send(paint.command('ok'));
  await waitFor(() => document.active.tiles.has('0,0'));
  const tile = document.active.tiles.get('0,0')!;
  expect(unpackTile(tile instanceof Uint8Array ? tile : await storage.read(tile))[3]).toBe(255);
  expect(document.state().canUndo).toBe(true);

  runtime.send({ type: 'undo' });
  await waitFor(() => !document.active.tiles.has('0,0'));

  const revision = document.revision;
  runtime.send(paint.command('fail'));
  runtime.send({ type: 'edit', edit: 'missing', command: undefined });
  await waitFor(() => events.filter((event) => event.type === 'error').length === 2);
  expect(
    events.filter((event) => event.type === 'error').map((event) => event.type === 'error' && event.message)
  ).toEqual(['Nothing to fill here.', 'Document edit "missing" is not installed.']);
  expect(document.revision).toBe(revision);
});

it('amends an interactive edit into one undo step, replies to requests and refuses stale amendments', async () => {
  // Fills tile 0,0 with the given alpha, replacing its own previous fill; 0 removes the fill.
  const shade = defineDocumentEdit({
    id: 'shade',
    parse: (input: unknown) => input as number,
    async run({ active, state }, alpha) {
      const session = state.get() as { before: TileData | undefined } | undefined;
      const before = session ? session.before : active!.tiles.get('0,0');
      // A zero alpha ends the session: its step is removed.
      state.set(alpha ? { before } : undefined);
      const after = new Uint8Array(TILE_BYTES).fill(alpha);
      const changes = alpha ? [{ layerId: active!.id, key: '0,0', before, after }] : [];
      const layer = alpha === 99 ? active : undefined;
      return { changes, layer: layer ?? undefined, amend: session !== undefined, reply: { alpha } };
    }
  });
  const { runtime, document, events, storage, waitFor } = await start({ edits: [shade] });
  const alphaAt = async () => {
    const tile = document.active.tiles.get('0,0');
    return tile && unpackTile(tile instanceof Uint8Array ? tile : await storage.read(tile))[3];
  };
  const replies = () => events.filter((event) => event.type === 'edited');
  const receipts = () => events.flatMap((event) => event.type === 'receipt' ? [event.receipt] : []);
  runtime.send({ type: 'receipts', hash: true });
  runtime.send(shade.command(10, 'a'));
  runtime.send(shade.command(20, 'b'));
  runtime.send(shade.command(30, 'c'));
  await waitFor(() => replies().length === 3);
  expect(replies()).toEqual(['a', 'b', 'c'].map((requestId, index) => ({
    type: 'edited', requestId, result: { ok: true, value: { alpha: (index + 1) * 10 } },
    settlement: { status: 'committed' }
  })));
  expect(await alphaAt()).toBe(30);
  expect(document.state().historyStates).toHaveLength(2);
  await waitFor(() => receipts().length === 3);
  expect(receipts()).toMatchObject(['a', 'b', 'c'].map((requestId, index) => ({
    opId: index + 1, requestId, kind: 'edit', status: 'committed', revision: index + 1, dirtyLayers: ['layer-1']
  })));
  expect(new Set(receipts().map(({ documentHash }) => documentHash)).size).toBe(3);
  expect(receipts()[2]?.documentHash).toBe(await documentHash({
    nodes: document.nodes, activeId: document.activeId, maskTarget: false, linearBlending: document.linearBlending()
  }, storage.read));

  runtime.send(shade.command(99, 'invalid'));
  await waitFor(() => replies().some(event => event.requestId === 'invalid'));
  expect(replies().at(-1)).toMatchObject({ result: { ok: false } });
  expect(await alphaAt()).toBe(30);
  expect(document.state().historyStates).toHaveLength(2);

  // Amending without changes removes the step, as cancelling the edit does.
  runtime.send(shade.command(0, 'd'));
  await waitFor(() => replies().length === 5);
  expect(await alphaAt()).toBeUndefined();
  expect(document.state().canUndo).toBe(false);

  // Another undo step in between makes the next amendment fail without changing the drawing.
  runtime.send(shade.command(40, 'e'));
  await waitFor(() => replies().length === 6);
  runtime.send({ type: 'layer', action: { type: 'add' } });
  runtime.send(shade.command(50, 'f'));
  await waitFor(() => replies().length === 7);
  expect(replies().at(-1)).toMatchObject({ requestId: 'f', result: { ok: false } });
  document.changeLayer({ type: 'select', id: document.layers[0]!.id });
  expect(await alphaAt()).toBe(40);
});

it('receipts correlate strokes and history, including interruption and a blocked brush command', async () => {
  const cancel = vi.fn();
  const pixels = new Uint8Array(TILE_BYTES);
  pixels.set([32, 0, 0, 255]);
  const engine: BrushEngine = ({ layer }) => ({
    add: async () => {}, preview() {}, cancel,
    finish: async () => [{ layerId: layer.id, key: '0,0', before: undefined, after: pixels }]
  });
  const paint = await start({ engine });
  const { runtime, events, document, storage, waitFor } = paint;
  const receipts = () => events.flatMap((event) => event.type === 'receipt' ? [event.receipt] : []);
  const begin = () => runtime.send({ type: 'begin', brush: defaultBrush(), samples: [{ x: 0, y: 0, pressure: 1, time: 0 }] });

  begin();
  runtime.send({ type: 'end' });
  await waitFor(() => receipts().length === 1);
  expect(receipts()[0]).toMatchObject({ kind: 'stroke', status: 'committed', revision: document.revision, dirtyLayers: ['layer-1'] });
  expect(receipts()[0]).not.toHaveProperty('documentHash');

  runtime.send({ type: 'receipts', hash: true });
  begin();
  runtime.send({ type: 'brush-command', requestId: 'load', brush: defaultBrush(), command: undefined });
  runtime.send({ type: 'undo' });
  runtime.send({ type: 'redo' });
  await waitFor(() => receipts().length === 5);
  expect(cancel).toHaveBeenCalledOnce();
  expect(receipts().slice(1)).toMatchObject([
    { kind: 'stroke', status: 'rolled-back', revision: 1, dirtyLayers: [], reason: 'undo' },
    { kind: 'edit', status: 'rejected', revision: 1, requestId: 'load', reason: 'Lift the pen before changing the brush load.' },
    { kind: 'history', status: 'committed', revision: 2, dirtyLayers: ['layer-1'] },
    { kind: 'history', status: 'committed', revision: 3, dirtyLayers: ['layer-1'] }
  ]);
  expect(receipts().map(({ opId }) => opId)).toEqual([1, 2, 3, 4, 5]);
  expect(receipts()[3]?.documentHash).not.toBe(receipts()[4]?.documentHash);
  expect(receipts()[4]?.documentHash).toBe(await documentHash({
    nodes: document.nodes, activeId: document.activeId, maskTarget: false, linearBlending: document.linearBlending()
  }, storage.read));
  await stop(paint);
});

it.each(['begin', 'layer', 'checkpoint', 'dispose', 'blending'] as const)(
  'reports the dirty layer when %s commits an active stroke',
  async (reason) => {
    const paint = await start({ engine: pixelStroke(), debugBridge: true });
    const { runtime, events, waitFor } = paint;
    const commands = {
      begin: beginPixelStroke(),
      layer: { type: 'layer', action: { type: 'add' } },
      checkpoint: { type: 'checkpoint' },
      dispose: { type: 'dispose' },
      blending: { type: 'blending', linear: false }
    } satisfies Record<typeof reason, PaintRuntimeCommand>;
    runtime.send(beginPixelStroke());
    runtime.send(commands[reason]);
    if (reason === 'begin') {
      runtime.send({ type: 'cancel' });
    }

    if (reason === 'dispose') {
      await waitFor(() => events.some(({ type }) => type === 'disposed'));
    } else {
      await stop(paint);
    }

    expect(receiptsFrom(events)[0]).toMatchObject({
      kind: 'stroke', status: 'committed', reason, revision: 1, dirtyLayers: ['layer-1'],
      documentHash: expect.any(String)
    });
    if (reason === 'blending') {
      expect(receiptsFrom(events)[1]).toMatchObject({ kind: 'edit', status: 'committed', revision: 2 });
      expect(receiptsFrom(events)[1]?.documentHash).not.toBe(receiptsFrom(events)[0]?.documentHash);
    }
  }
);

it('rolls a preview back before applying history-source', async () => {
  const preview = receiptPreview();
  const paint = await start({ edits: [preview], debugBridge: true });
  const { runtime, renderer, events, document, waitFor } = paint;
  runtime.send({ type: 'layer', action: { type: 'add' } });
  await waitFor(() => receiptsFrom(events).length === 1);
  const before = receiptsFrom(events)[0];
  runtime.send(preview.command('tile', 'preview'));
  runtime.send({ type: 'history-source', id: document.latestHistoryId! });
  runtime.send({ type: 'checkpoint' });
  await waitFor(() => events.some(({ type }) => type === 'checkpointed'));
  await vi.advanceTimersByTimeAsync(10);

  expect(receiptsFrom(events).slice(1)).toMatchObject([
    { opId: 2, status: 'rolled-back', reason: 'history-source', revision: before?.revision, documentHash: before?.documentHash },
    { opId: 3, status: 'committed', kind: 'history', revision: document.revision }
  ]);
  expect(renderer.render.mock.lastCall?.[0]).toBe(document.layers);
  expect(document.historySourceSnapshot().id).toBe(document.latestHistoryId);
  await stop(paint);
});

it.each(['undo', 'redo'] as const)('%s with an empty stack still cancels an active stroke', async (type) => {
  const cancel = vi.fn();
  const engine: BrushEngine = () => ({ add: async () => {}, preview() {}, cancel, finish: async () => [] });
  const paint = await start({ engine, debugBridge: true });
  const { runtime, events, document, waitFor } = paint;
  runtime.send(beginPixelStroke());
  runtime.send({ type });
  runtime.send({ type: 'checkpoint' });
  await waitFor(() => events.some(({ type: event }) => event === 'checkpointed'));
  await vi.advanceTimersByTimeAsync(10);

  expect(receiptsFrom(events)).toMatchObject([{ kind: 'stroke', status: 'rolled-back', reason: type }]);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(document.state().canUndo).toBe(false);
  await stop(paint);
});

it('keeps a tile preview open through commands that change nothing', async () => {
  const preview = receiptPreview();
  const paint = await start({ edits: [preview], debugBridge: true });
  const { runtime, renderer, events, document, waitFor } = paint;
  runtime.send(preview.command('tile', 'preview'));
  await waitFor(() => events.some((event) => event.type === 'edited' && event.requestId === 'preview'));
  runtime.send({ type: 'history-source', id: document.historySourceSnapshot().id });
  runtime.send({ type: 'blending', linear: document.linearBlending() });
  runtime.send({ type: 'redo' });
  runtime.send({ type: 'layer', action: { type: 'update', id: document.activeId, patch: { name: document.active.name } } });
  runtime.send({ type: 'layer', action: { type: 'move', id: document.activeId, direction: 1 } });
  runtime.send({ type: 'checkpoint' });
  await waitFor(() => events.some(({ type }) => type === 'checkpointed'));
  await vi.advanceTimersByTimeAsync(10);

  expect(receiptsFrom(events)).toEqual([]);
  expect(renderer.render.mock.lastCall?.[0]).not.toBe(document.layers);

  runtime.send({ type: 'layer', action: { type: 'add' } });
  await waitFor(() => receiptsFrom(events).length === 2);
  expect(receiptsFrom(events)).toMatchObject([
    { opId: 1, kind: 'edit', status: 'rolled-back', reason: 'layer-changed' },
    { kind: 'layer', status: 'committed' }
  ]);
  await stop(paint);
});

it('correlates a tile preview with a queued Copy rollback before publishing its preview state', async () => {
  const seed = defineDocumentEdit({
    id: 'seed-selection',
    parse: () => undefined,
    async run({ active }) {
      return {
        changes: [{ layerId: active!.id, key: '0,0', before: undefined, after: new Uint8Array(TILE_BYTES).fill(255) }],
        selection: polygonSelection([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }])
      };
    }
  });
  const preview = receiptPreview();
  const paint = await start({ edits: [seed, preview] });
  const { runtime, events, document, waitFor } = paint;
  runtime.send(seed.command(undefined, 'seed'));
  await waitFor(() => events.some((event) => event.type === 'edited' && event.requestId === 'seed'));
  const revision = document.revision;

  runtime.send(preview.command('tile', 'preview'));
  runtime.send({ type: 'selection', action: 'copy', layerId: document.activeId, layerRevision: document.layerRevision });
  await waitFor(() => events.some((event) => event.type === 'selection' && event.hasClipboard));

  const opened = events.filter((event) => event.type === 'edited').find((event) => event.requestId === 'preview');
  expect(opened).toMatchObject({
    previewOpId: expect.any(Number),
    result: { ok: true, value: { revision } }
  });
  const previewOpId = opened?.previewOpId;
  const rollback = events.find((event) => event.type === 'receipt' && event.receipt.opId === previewOpId);
  expect(rollback).toMatchObject({
    receipt: { kind: 'edit', status: 'rolled-back', requestId: 'preview', reason: 'selection', revision }
  });
  expect(events.indexOf(rollback!)).toBeGreaterThan(events.indexOf(opened!));
  expect(document.revision).toBe(revision);
  expect(events.some((event) => event.type === 'state' && event.transaction?.opId === previewOpId)).toBe(false);
  expect(paint.milestones.filter(({ opId }) => opId === previewOpId)).toMatchObject([
    { milestone: 'accepted', preview: true, requestId: 'preview', revision },
    { milestone: 'rolled-back', reason: 'selection', requestId: 'preview', revision }
  ]);

  // A follow-up already posted when Copy interrupted the preview must not reopen it.
  runtime.send({ ...preview.command('tile', 'stale-preview'), previewOpId });
  await waitFor(() => events.some((event) => event.type === 'edited' && event.requestId === 'stale-preview'));
  const stale = events.find((event) => event.type === 'edited' && event.requestId === 'stale-preview');
  expect(stale).toEqual({
    type: 'edited', requestId: 'stale-preview', result: { ok: true, value: undefined },
    settlement: { status: 'noop', reason: 'The edit changed nothing.' }
  });
  await stop(paint);
});

it('acknowledges a replacement preview before publishing its predecessor’s receipt', async () => {
  const preview = receiptPreview();
  const paint = await start({ edits: [preview], generation: 18, subscribeMilestones: false });
  const { send, waitFor, traffic, document } = paint;
  send(preview.command('floating', 'first'));
  send(preview.command('commit-and-preview', 'replacement'));
  send({ type: 'undo' });
  send({ type: 'dispose', handoff: true });
  await waitFor(() => traffic.some(({ type }) => type === 'disposed'));

  const accepted = (requestId: string) => traffic.find((event) => event.type === 'receipt' && 'lifecycle' in event &&
    event.lifecycle.requestId === requestId && event.lifecycle.milestone === 'accepted' && event.lifecycle.preview);
  const first = accepted('first');
  const next = accepted('replacement');
  expect(first).toMatchObject({ lifecycle: { generation: 18, opId: 1, revision: 0 } });
  expect(next).toMatchObject({ lifecycle: { generation: 18, opId: 3, revision: 1 } });
  const firstReceipt = traffic.find((event) => event.type === 'receipt' && 'receipt' in event && event.receipt.opId === 1);
  expect(firstReceipt).toMatchObject({ receipt: { requestId: 'replacement', status: 'committed' } });
  expect(traffic.indexOf(next!)).toBeLessThan(traffic.indexOf(firstReceipt!));
  expect(traffic).toContainEqual(expect.objectContaining({ type: 'receipt', receipt: expect.objectContaining({
    opId: 3, status: 'rolled-back', reason: 'undo'
  }) }));
  expect(traffic.filter((event) => event.type === 'receipt' && 'lifecycle' in event)).toEqual([first, next]);
  expect(document.state().canRedo).toBe(true);
});

it('drops stale v1 generations and coalesces validated sample batches while a stroke is active', async () => {
  const added = vi.fn(async (_samples: readonly import('./brush').Sample[]) => {});
  const { runtime, send, waitFor, milestones, events } = await start({
    generation: 19,
    debugBridge: true,
    engine: () => ({ add: added, preview() {}, cancel() {}, finish: async () => [] })
  });
  const begin = beginPixelStroke();
  send({ ...begin, samples: [{ x: NaN, y: 0, pressure: 1, time: 0 }, ...begin.samples] });
  await waitFor(() => added.mock.calls.length === 1);
  const sample = (time: number) => ({ x: time, y: 0, pressure: 1, time });
  send({ type: 'samples', samples: [sample(2)] });
  runtime.receive(encodePaintInput({ type: 'cancel' }, 18, 100));
  runtime.receive({ ...encodePaintInput({ type: 'cancel' }, 18, 101), payload: { type: 'not-a-command' } });
  runtime.receive(encodePaintInput({ type: 'cancel' }, 19, 3));
  runtime.receive(encodePaintInput({
    type: 'init', canvas: new OffscreenCanvas(1, 1), size: { width: 1, height: 1 }, dpr: 1
  }, 19, 100));
  send({ type: 'samples', samples: [sample(3), { ...sample(4), pressure: NaN }], predicted: [{ ...sample(5), time: NaN }] });
  send({ type: 'cancel' });
  send({ type: 'dispose' });
  await waitFor(() => events.some(({ type }) => type === 'disposed'));
  expect(added.mock.calls.map(([samples]) => samples.map(({ time }) => time))).toEqual([[0], [2, 3]]);
  expect(events.filter(({ type }) => type === 'error')).toEqual([]);
  expect(events.filter(({ type }) => type === 'ingress-warning')).toMatchObject([
    { generation: 19, seq: 2, reason: 'invalid-samples', discarded: 1 },
    { generation: 18, seq: 100, reason: 'wrong-generation' },
    { generation: 18, seq: 0, reason: 'wrong-generation' },
    { generation: 19, seq: 3, reason: 'out-of-order' },
    { generation: 19, seq: 100, reason: 'second-init' },
    { generation: 19, seq: 4, reason: 'invalid-samples', discarded: 2 }
  ]);
  expect(milestones.slice(0, 2)).toMatchObject([
    { generation: 19, ingressSeq: 2, opId: 1, milestone: 'accepted', preview: true },
    { generation: 19, ingressSeq: 2, opId: 1, milestone: 'rolled-back', reason: 'cancel' }
  ]);
});

it('fails the connection on a malformed message from its own generation after init', async () => {
  const { runtime, waitFor, events } = await start({ generation: 21 });
  runtime.receive({ not: 'an envelope' });
  runtime.receive({ ...encodePaintInput({ type: 'cancel' }, 21, 50), payload: { type: 'not-a-command' } });
  await waitFor(() => events.filter(({ type }) => type === 'error').length === 2);
  expect(events.filter(({ type }) => type === 'error')).toMatchObject([
    { message: expect.stringContaining('Expected a v1 Paint protocol envelope.'), recoverable: false },
    { message: expect.stringContaining('Invalid Paint protocol message.'), recoverable: false }
  ]);
});

it('certifies both revisions when the first primary frame submits the newer document', async () => {
  const paint = await start({ presentFrames: true });
  const { send, renderer, waitFor, milestones } = paint;
  const submitted = renderer.submitted.mock.calls.length;
  renderer.render.mockImplementationOnce(async () => {});
  send({ type: 'layer', action: { type: 'add' } });
  send({ type: 'layer', action: { type: 'add' } });
  await waitFor(() => renderer.submitted.mock.calls.length > submitted);
  const presentation = () => milestones.filter(({ milestone }) => milestone.startsWith('present'));
  expect(presentation()).toEqual([]);

  send({ type: 'view', camera: defaultCamera(), size: { width: 260, height: 260 }, dpr: 1 });
  await waitFor(() => presentation().length === 2);
  expect(presentation()).toMatchObject([
    { milestone: 'presented', revision: 1, rendererEpoch: 1 },
    { milestone: 'presented', revision: 2, rendererEpoch: 1 }
  ]);
  await stop(paint);
});

it('sends only preview acceptance for an ordinary v1 editor connection', async () => {
  const float = receiptPreview();
  const paint = await start({ generation: 24, presentFrames: true, subscribeMilestones: false, edits: [float] });
  paint.send({ type: 'layer', action: { type: 'add' } });
  paint.send(float.command('tile', 'local'));
  paint.send({ type: 'undo' });
  await stop(paint);
  const milestones = paint.traffic.flatMap((event) => event.type === 'receipt' && 'lifecycle' in event ? [event.lifecycle] : []);
  expect(milestones).toMatchObject([
    { milestone: 'accepted', preview: true, kind: 'edit', requestId: 'local' }
  ]);
});

it('finishes a queued save before the frame and records a rejected primary fence', async () => {
  const paint = await start({ presentFrames: true });
  const { send, renderer, waitFor, milestones, events } = paint;
  renderer.submitted.mockRejectedValueOnce(new Error('Primary fence failed'));
  send({ type: 'layer', action: { type: 'add' } });
  send({ type: 'save' });
  await waitFor(() => events.some((event) => event.type === 'error' && event.message === 'Primary fence failed'));

  expect(milestones).toMatchObject([
    { milestone: 'accepted', opId: 1 },
    { milestone: 'committed', opId: 1, revision: 1 },
    { milestone: 'durability-skipped', reason: 'memory', opId: 1, savedRevision: 1, saveVersion: 1 },
    { milestone: 'presentation-skipped', reason: 'failed', opId: 1, revision: 1, rendererEpoch: 1 }
  ]);
  await stop(paint);
});

it('keeps a saved checkpoint when device loss invalidates a pending fence', async () => {
  const paint = await start({ presentFrames: true });
  const { send, storage, renderer, loseDevice, waitFor, milestones } = paint;
  let finishFence!: () => void;
  const fence = new Promise<void>((resolve) => { finishFence = resolve; });
  const submitted = renderer.submitted.mock.calls.length;
  renderer.submitted.mockReturnValueOnce(fence);
  send({ type: 'layer', action: { type: 'add' } });
  send({ type: 'save' });
  await waitFor(() => renderer.submitted.mock.calls.length > submitted);
  expect(storage.save).toHaveBeenCalledOnce();
  expect(milestones.at(-1)).toMatchObject({ milestone: 'durability-skipped', reason: 'memory', savedRevision: 1 });
  loseDevice();
  finishFence();
  await stop(paint);
  expect(milestones.at(-1)).toMatchObject({
    milestone: 'presentation-skipped', reason: 'device-lost', revision: 1, rendererEpoch: 1
  });
  expect(milestones.some(({ milestone }) => milestone === 'presented')).toBe(false);
});

it('rejects a replacement renderer that reports its own failure during startup', async () => {
  const paint = await start({
    onRendererStart(epoch, lose) {
      if (epoch === 2) {
        lose('Replacement device disconnected', gpuError('lost', 'Replacement device disconnected'));
      }
    }
  });
  const { send, renderer, loseDevice, waitFor, events } = paint;
  loseDevice();
  send({ type: 'recover' });
  await waitFor(() => renderer.destroy.mock.calls.length === 2);
  expect(events.filter(({ type }) => type === 'ready')).toHaveLength(1);
  expect(events.filter((event) => event.type === 'error' && event.recoverable)).toHaveLength(2);

  send({ type: 'recover' });
  await waitFor(() => events.filter(({ type }) => type === 'ready').length === 2);
  await stop(paint);
});

it('certifies the primary presentation while a secondary target is still rendering', async () => {
  const paint = await start({ generation: 25, presentFrames: true });
  const { runtime, send, renderer, waitFor, milestones } = paint;
  const secondary = new OffscreenCanvas(1, 1);
  let finishTarget!: () => void;
  const pendingTarget = new Promise<void>((resolve) => { finishTarget = resolve; });
  const render = renderer.render.getMockImplementation()!;
  renderer.render.mockImplementation((...args) => args[5] === secondary ? pendingTarget : render(...args));
  try {
    runtime.setTarget('optional', { canvas: secondary, camera: defaultCamera(), size: { width: 1, height: 1 }, dpr: 1 });
    send({ type: 'layer', action: { type: 'add' } });
    await waitFor(() => renderer.render.mock.calls.some((args) => args[5] === secondary));
    await waitFor(() => milestones.some((event) => event.milestone === 'presented' && event.revision === 1));
  } finally {
    finishTarget();
    await stop(paint);
  }
});

it('keeps a preview open while a feature change commits and saves', async () => {
  const preview = receiptPreview();
  const paint = await start({ edits: [preview], features: [symmetryFeature], debugBridge: true });
  const { runtime, renderer, events, document, storage, waitFor } = paint;
  runtime.send(preview.command('floating', 'preview'));
  runtime.send(preview.command('tile'));
  runtime.send({ type: 'operation', requestId: 'symmetry', operation: {
    id: 'document.configureFeature', params: {
      feature: 'symmetry', command: { ...defaultPaintSymmetry(), mode: 'radial' }
    }
  } });
  runtime.send({ type: 'checkpoint' });
  await waitFor(() => events.some(({ type }) => type === 'checkpointed'));
  await vi.advanceTimersByTimeAsync(10);

  expect(receiptsFrom(events)).toEqual([]);
  expect(renderer.setFloating.mock.lastCall?.[0]).toBeDefined();
  expect(document.layerRevision).toBe(0);
  expect(storage.save.mock.lastCall?.[0].features?.symmetry).toMatchObject({ mode: 'radial' });
  await stop(paint);
  expect(receiptsFrom(events)).toContainEqual(expect.objectContaining({
    kind: 'feature', status: 'committed', requestId: 'symmetry', revision: 1, documentHash: expect.any(String)
  }));
});

it('commits the active stroke before publishing a feature change', async () => {
  const paint = await start({ engine: pixelStroke(), features: [symmetryFeature], debugBridge: true });
  const { runtime, events, document, waitFor } = paint;
  const symmetry = { ...defaultPaintSymmetry(), mode: 'vertical' };
  runtime.send(beginPixelStroke());
  runtime.send({ type: 'operation', requestId: 'symmetry-during-stroke', operation: {
    id: 'document.configureFeature', params: { feature: 'symmetry', command: symmetry }
  } });
  await waitFor(() => events.some((event) => event.type === 'operated' && event.requestId === 'symmetry-during-stroke'));

  expect(document.state()).toMatchObject({ layerRevision: 1, revision: 2, canUndo: true });
  expect(document.features.symmetry).toEqual(symmetry);
  const state = events.findLast((event) => event.type === 'state');
  expect(state).toMatchObject({ features: { symmetry }, document: { layerRevision: 1, revision: 2 } });
  expect(state).not.toHaveProperty('transaction');

  // The remaining pointer packets for the finished gesture do not write any more pixels.
  runtime.send({ type: 'samples', samples: [{ x: 20, y: 20, pressure: 1, time: 9 }] });
  runtime.send({ type: 'replace-stroke', samples: [{ x: 20, y: 20, pressure: 1, time: 9 }] });
  runtime.send({ type: 'end' });
  await stop(paint);
  expect(receiptsFrom(events)).toMatchObject([
    { kind: 'stroke', status: 'committed', reason: 'feature', revision: 1 },
    { kind: 'feature', status: 'committed', revision: 2 }
  ]);
});

it('ignores unchanged raw feature commands in version 1 intent replay', async () => {
  const generation = 1;
  const afterDispatch = vi.fn();
  const recordedMutationFailed = vi.fn();
  const paint = await start({
    generation, engine: pixelStroke(), features: [symmetryFeature], debugBridge: true,
    intentReplay: {
      engineVersion: 1,
      signal: new AbortController().signal,
      baseline: { camera: defaultCamera() },
      strokeInputs: () => ({}),
      verifyStroke: async () => {},
      allocateId: () => crypto.randomUUID(),
      progress: (draw) => draw,
      queuedView: () => false,
      beforeDispatch: () => undefined,
      afterDispatch,
      recordedMutationFailed,
      idle: { ...systemClock, elapsed: (elapsed) => elapsed }
    }
  });
  const { runtime, events, document, storage, waitFor } = paint;
  const state = () => events.findLast(({ type }) => type === 'state');
  const same = symmetryFeature.command(defaultPaintSymmetry());
  try {
    runtime.receiveRecordedMutation(same, generation, 2);
    await waitFor(() => afterDispatch.mock.lastCall?.[0] === 2);
    expect(state()).toMatchObject({ saveState: 'saved' });
    expect(storage.save).not.toHaveBeenCalled();

    runtime.receive(encodeRecordedPaintInput(beginPixelStroke(), generation, 3));
    runtime.receiveRecordedMutation(same, generation, 4);
    await waitFor(() => afterDispatch.mock.lastCall?.[0] === 4);
    expect(state()).toMatchObject({ transaction: { kind: 'stroke' } });
    expect(document.layerRevision).toBe(0);

    const changed = { ...defaultPaintSymmetry(), mode: 'vertical' } as const;
    runtime.receiveRecordedMutation(symmetryFeature.command(changed), generation, 5);
    await waitFor(() => afterDispatch.mock.lastCall?.[0] === 5);
    expect(document.features.symmetry).toEqual(changed);
    expect(document.layerRevision).toBe(1);
    expect(document.revision).toBe(1);
    expect(recordedMutationFailed).not.toHaveBeenCalled();
  } finally {
    await runtime.terminate();
  }
});

it('confirms an unchanged edit as a no-op while retiring its preview without history', async () => {
  const preview = receiptPreview();
  const paint = await start({ edits: [preview] });
  const { runtime, events, waitFor, document } = paint;
  try {
    runtime.send(preview.command('floating', 'open'));
    await waitFor(() => events.some((event) => event.type === 'edited' && event.requestId === 'open'));
    runtime.send(preview.command('confirm-unchanged', 'confirm'));
    await waitFor(() => events.some((event) => event.type === 'edited' && event.requestId === 'confirm'));

    expect(events.findLast((event) => event.type === 'edited')).toMatchObject({
      requestId: 'confirm', result: { ok: true }, settlement: { status: 'noop', reason: 'No movement.' }
    });
    expect(receiptsFrom(events)).toMatchObject([
      { status: 'rolled-back', reason: 'preview-cleared', requestId: 'confirm' }
    ]);
    expect(document.state().canUndo).toBe(false);
  } finally {
    await stop(paint);
  }
});

it('rolls back the newly opened preview when overview preparation fails after commit', async () => {
  const preview = receiptPreview();
  const paint = await start({ edits: [preview] });
  const { runtime, renderer, events, waitFor } = paint;
  renderer.prepareOverview.mockRejectedValueOnce(new Error('Overview failed'));
  runtime.send(preview.command('commit-and-preview', 'open'));
  await waitFor(() => events.some(({ type }) => type === 'edited'));
  expect(events.find(({ type }) => type === 'edited')).toMatchObject({
    requestId: 'open', result: { ok: false, error: 'Overview failed' }
  });
  expect(renderer.setFloating).toHaveBeenLastCalledWith(undefined);
  expect(receiptsFrom(events)).toMatchObject([
    { opId: 1, status: 'committed', dirtyLayers: ['layer-1'] },
    { opId: 2, status: 'rolled-back', reason: 'edit-failed', dirtyLayers: [] }
  ]);

  runtime.send({ type: 'layer', action: { type: 'add' } });
  await stop(paint);
  expect(receiptsFrom(events).at(-1)).toMatchObject({ opId: 3, kind: 'layer', status: 'committed' });
});

it('skips empty history, unchanged layers and registered edits with no changes', async () => {
  const preview = receiptPreview();
  const paint = await start({ edits: [preview] });
  const { runtime, document, events } = paint;
  runtime.send({ type: 'undo' });
  runtime.send({ type: 'redo' });
  runtime.send({ type: 'history-source', id: document.historySourceSnapshot().id });
  runtime.send({ type: 'layer', action: { type: 'delete', id: document.activeId } });
  runtime.send({ type: 'layer', action: { type: 'update', id: document.activeId, patch: { name: document.active.name } } });
  runtime.send({ type: 'layer', action: { type: 'select', id: 'missing' } });
  runtime.send(preview.command('noop', 'noop'));
  runtime.send({ type: 'layer', action: { type: 'add' } });
  await stop(paint);

  expect(events.find(({ type }) => type === 'edited')).toMatchObject({ requestId: 'noop', result: { ok: true } });
  expect(receiptsFrom(events)).toMatchObject([{ opId: 8, kind: 'layer', revision: 1 }]);
});

it('still answers an unchanged history source or blending with a state event', async () => {
  const paint = await start();
  const { runtime, document, events, waitFor } = paint;
  for (const command of [
    { type: 'history-source', id: document.historySourceSnapshot().id },
    { type: 'blending', linear: document.linearBlending() }
  ] as const) {
    const posted = events.length;
    runtime.send(command);
    await waitFor(() => events.slice(posted).some(({ type }) => type === 'state'));
  }

  await stop(paint);
  expect(receiptsFrom(events)).toEqual([]);
});

it('skips a completed stroke that returned no changed tiles', async () => {
  const engine: BrushEngine = () => ({ add: async () => {}, preview() {}, cancel() {}, finish: async () => [] });
  const paint = await start({ engine });
  const { runtime, events } = paint;
  runtime.send(beginPixelStroke());
  runtime.send({ type: 'end' });
  runtime.send({ type: 'layer', action: { type: 'add' } });
  await stop(paint);

  expect(receiptsFrom(events)).toMatchObject([{ opId: 2, kind: 'layer', revision: 1 }]);
});

it.each(['dispose', 'terminate'] as const)('%s handles pending receipt hashes and an active preview', async (mode) => {
  const preview = receiptPreview();
  const paint = await start({ edits: [preview], debugBridge: true });
  const { runtime, storage, events, waitFor } = paint;
  runtime.send(preview.command('commit-and-preview', 'open'));
  if (mode === 'dispose') {
    await stop(paint);
    expect(receiptsFrom(events)).toMatchObject([
      { opId: 1, status: 'committed', documentHash: expect.any(String) },
      { opId: 2, status: 'rolled-back', reason: 'dispose', documentHash: expect.any(String) }
    ]);
    expect(events.slice(-2).map(({ type }) => type)).toEqual(['receipt', 'disposed']);
    expect(storage.read.mock.invocationCallOrder[0]).toBeLessThan(storage.close.mock.invocationCallOrder[0]!);
  } else {
    runtime.terminate();
    await waitFor(() => storage.close.mock.calls.length === 1);
    await vi.advanceTimersByTimeAsync(10);
    expect(receiptsFrom(events)).toEqual([]);
    expect(storage.read).not.toHaveBeenCalled();
  }
});

it('publishes the import receipt after rolling back the interrupted stroke', async () => {
  const paint = await start({ engine: pixelStroke(), debugBridge: true });
  const { runtime, events } = paint;
  const imported = createDocument();
  imported.changeLayer({ type: 'add' });
  runtime.send(beginPixelStroke());
  runtime.send({
    type: 'import', requestId: 'import',
    text: encodeDocument(snapshotDocument(imported.nodes, imported.activeId, defaultCamera()))
  });
  await stop(paint);

  expect(receiptsFrom(events)).toMatchObject([
    { opId: 1, kind: 'stroke', status: 'rolled-back', reason: 'replace-drawing', revision: 0, dirtyLayers: [] },
    { opId: 2, kind: 'import', status: 'committed', requestId: 'import', revision: 1,
      dirtyLayers: [imported.activeId], documentHash: expect.any(String) }
  ]);
});

it('shows floating pixels of an edit and clears them after its result, keeping the frame until it has loaded', async () => {
  // `lift` shows a tile's worth of pixels, `move` moves them, `drop` commits a tile and `fail` throws after clearing.
  const float = defineDocumentEdit({
    id: 'float',
    parse: (input: unknown) => input as 'lift' | 'move' | 'drop' | 'fail' | 'cancel',
    async run({ active, floating }, command) {
      if (command === 'lift') {
        const bounds = { left: 0, top: 0, right: 2, bottom: 2 };
        floating.show({
          layerId: active!.id,
          bounds,
          pixels: new Uint8Array(16),
          matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          interpolation: 'smooth'
        });
      } else if (command === 'move') {
        floating.move([1, 0, 5, 0, 1, 0, 0, 0, 1], 'pixels');
      } else {
        await floating.clear();
        if (command === 'fail') throw new Error('The transform is too thin to draw.');
        if (command === 'drop') {
          const after = new Uint8Array(TILE_BYTES).fill(255);
          return { changes: [{ layerId: active!.id, key: '0,0', before: undefined, after }] };
        }
      }

      return { changes: [] };
    }
  });
  const { runtime, renderer, document, events, waitFor } = await start({ edits: [float] });
  const replies = () => events.filter((event) => event.type === 'edited').length;
  runtime.send(float.command('lift', 'a'));
  runtime.send(float.command('move', 'b'));
  await waitFor(() => replies() === 2);
  expect(renderer.setFloating).toHaveBeenLastCalledWith(expect.objectContaining({ layerId: document.active.id }));
  expect(renderer.moveFloating).toHaveBeenLastCalledWith([1, 0, 5, 0, 1, 0, 0, 0, 1], 'pixels', undefined);
  expect(document.state().canUndo).toBe(false);

  // The result replaces the floating pixels after it is committed and restored, holding the presented frame.
  runtime.send(float.command('drop', 'c'));
  await waitFor(() => replies() === 3);
  expect(document.state().canUndo).toBe(true);
  expect(renderer.setFloating).toHaveBeenLastCalledWith(undefined);
  expect(renderer.restore.mock.invocationCallOrder.at(-1)).toBeLessThan(
    renderer.setFloating.mock.invocationCallOrder.at(-1)!
  );
  expect(renderer.holdPresented).toHaveBeenCalledOnce();

  // Without changes nothing is held; a failed result still clears the floating pixels.
  runtime.send(float.command('lift', 'd'));
  runtime.send(float.command('cancel', 'e'));
  runtime.send(float.command('lift', 'f'));
  runtime.send(float.command('fail', 'g'));
  await waitFor(() => replies() === 7);
  expect(renderer.setFloating).toHaveBeenLastCalledWith(undefined);
  expect(renderer.setFloating).toHaveBeenCalledTimes(7);
  expect(renderer.holdPresented).toHaveBeenCalledOnce();
});

it('shows an edit preview in place of layer tiles without changing the document, and drops it when the document changes', async () => {
  const red = new Uint8Array(TILE_BYTES).fill(255);
  const blue = new Uint8Array(TILE_BYTES).fill(128);
  /** History ids each `peek` command saw. */
  const seen: number[][] = [];
  /** Document revisions each `peek` command saw. */
  const revisions: number[] = [];
  // `paint` commits red into tile 0,0; `show` previews blue there and a transparent 1,0; `apply` commits blue.
  const peek = defineDocumentEdit({
    id: 'peek',
    parse: (input: unknown) => input as 'paint' | 'show' | 'clear' | 'apply',
    async run({ active, history, revision, preview }, command) {
      seen.push(history.map(({ id }) => id));
      revisions.push(revision);
      if (command === 'paint') {
        return { changes: [{ layerId: active!.id, key: '0,0', before: active!.tiles.get('0,0'), after: red }] };
      }

      if (command === 'show') {
        preview.show([
          { layerId: active!.id, key: '0,0', pixels: blue },
          { layerId: active!.id, key: '1,0', pixels: undefined }
        ]);
        return { changes: [] };
      }

      preview.clear();
      return command === 'apply'
        ? { changes: [{ layerId: active!.id, key: '0,0', before: active!.tiles.get('0,0'), after: blue }] }
        : { changes: [] };
    }
  });
  const { runtime, renderer, document, events, storage, waitFor } = await start({ edits: [peek] });
  const replies = () => events.filter((event) => event.type === 'edited').length;
  const shownTile = () => (renderer.render.mock.lastCall![0] as Layer[])[0]!.tiles.get('0,0');
  const restoredKeys = () => (renderer.restore.mock.lastCall![0] as TileChange[]).map(({ key }) => key).sort();
  runtime.send(peek.command('paint', 'a'));
  runtime.send(peek.command('show', 'b'));
  await waitFor(() => replies() === 2 && shownTile() === blue);
  expect(seen.at(-1)).toEqual([1]);
  expect(restoredKeys()).toEqual(['0,0', '1,0']);

  // The document, its history and its autosave keep the committed pixels.
  const committed = async () => {
    const data = document.active.tiles.get('0,0')!;
    return unpackTile(data instanceof Uint8Array ? data : await storage.read(data))[0];
  };
  expect(await committed()).toBe(255);
  expect(document.undoSteps()).toHaveLength(1);
  runtime.send({ type: 'save' });
  await waitFor(() => storage.save.mock.calls.length > 0);
  const saved = await readSavedTile(storage, document.active.id, '0,0');
  expect(saved[0]).toBe(255);

  // A command of the same edit that clears the preview reloads its tiles and leaves the document alone.
  runtime.send(peek.command('clear', 'c'));
  await waitFor(() => replies() === 3);
  expect(restoredKeys()).toEqual(['0,0', '1,0']);
  expect(document.undoSteps()).toHaveLength(1);

  // Anything else that changes the document ends the preview: here, selecting the layer again.
  runtime.send(peek.command('show', 'd'));
  await waitFor(() => replies() === 4 && shownTile() === blue);
  runtime.send({ type: 'layer', action: { type: 'select', id: document.active.id } });
  await waitFor(() => shownTile() !== blue);
  expect(renderer.render.mock.lastCall![0]).toBe(document.layers);
  // Edits see that change in the revision, which their own commands without changes leave alone.
  runtime.send(peek.command('clear', 'e'));
  await waitFor(() => replies() === 5);
  expect(revisions.slice(1, 4)).toEqual([revisions[1], revisions[1], revisions[1]]);
  expect(revisions[4]).toBeGreaterThan(revisions[3]!);

  // Committing the result with the preview cleared is one undo step, which replaces the preview without a blank frame.
  runtime.send(peek.command('show', 'f'));
  runtime.send(peek.command('apply', 'g'));
  await waitFor(() => replies() === 7);
  expect(document.undoSteps()).toHaveLength(2);
  expect(restoredKeys()).toEqual(['0,0', '0,0', '1,0']);
  expect(renderer.holdPresented).toHaveBeenCalledOnce();
  expect(await committed()).toBe(128);
  runtime.send({ type: 'undo' });
  await waitFor(() => document.undoSteps().length === 1);
  expect(await committed()).toBe(255);
});

/** The unpacked pixels of tile `key` of layer `layerId` in the latest checkpoint `storage` saved. */
async function readSavedTile(storage: PaintStorage & { save: ReturnType<typeof vi.fn> }, layerId: string, key: string) {
  const snapshot = storage.save.mock.lastCall![0] as ReturnType<typeof snapshotDocument>;
  const layer = snapshot.layers.find((candidate) => candidate.id === layerId)!;
  const data = ('tiles' in layer ? layer.tiles : []).find((tile) => tile.key === key)!.pixels;
  return unpackTile(data instanceof Uint8Array ? data : await storage.read(data));
}

it('reports the layers with paint in the view and in watched regions', async () => {
  const paint = defineDocumentEdit({
    id: 'paint-tile',
    parse: (input: unknown) => input as string,
    async run({ active }, key) {
      return {
        changes: [{ layerId: active!.id, key, before: undefined, after: new Uint8Array(TILE_BYTES).fill(255) }]
      };
    }
  });
  const { runtime, document, events, waitFor } = await start({ edits: [paint] });
  const latestState = () => events.filter((event) => event.type === 'state').at(-1);
  runtime.send(paint.command('40,0'));
  runtime.send({ type: 'watch-regions', regions: { far: { left: 40 * 256, top: 0, width: 100, height: 100 } } });
  await waitFor(() => document.active.tiles.has('40,0'));
  const beforeUndo = document.revision;
  runtime.send({ type: 'undo' });
  runtime.send({ type: 'redo' });
  await waitFor(() => latestState()!.document.revision >= beforeUndo + 2);
  const state = latestState()!;
  expect(state.type === 'state' && state.layersInRegions).toEqual({ far: [document.active.id] });
  expect(state.type === 'state' && state.layersInView).toEqual([]);
  expect(state.type === 'state' && state.document.layers[0]!.tileCount).toBe(1);
});

it('keeps the selection that edits return, shows it, hands it to the next edit and drops it for an opened drawing', async () => {
  const select = defineDocumentEdit({
    id: 'select',
    parse: (input: unknown) => input as number,
    async run(_, side) {
      return {
        changes: [],
        selection: polygonSelection([
          { x: 0, y: 0 },
          { x: side, y: 0 },
          { x: side, y: side },
          { x: 0, y: side }
        ])
      };
    }
  });
  const seen = defineDocumentEdit({
    id: 'seen',
    parse: (input: unknown) => input,
    async run({ selection }) {
      return { changes: [], reply: selectionBounds(selection) };
    }
  });
  const { runtime, renderer, events, document, waitFor } = await start({ edits: [select, seen] });
  const selections = () => events.filter((event) => event.type === 'selection');
  runtime.send(select.command(10));
  await waitFor(() => selections().length === 1);
  expect(selections()[0]).toMatchObject({
    selection: { selected: true, inverted: false, bounds: { left: 0, top: 0, right: 10, bottom: 10 } },
    hasClipboard: false
  });
  const shown = renderer.setSelection.mock.lastCall![0] as SelectionMask;
  expect(selectionBounds(shown)).toEqual({ left: 0, top: 0, right: 10, bottom: 10 });
  // A selection change is not an undo step.
  expect(document.state().canUndo).toBe(false);

  runtime.send(seen.command(undefined, 'r'));
  await waitFor(() => events.some((event) => event.type === 'edited'));
  expect(events.find((event) => event.type === 'edited')).toMatchObject({
    result: { ok: true, value: { left: 0, top: 0, right: 10, bottom: 10 } }
  });
  expect(receiptsFrom(events)).toEqual([]);

  runtime.send({ type: 'selection-view', animate: false, preview: { kind: 'hidden' } });
  expect(renderer.previewSelection).toHaveBeenLastCalledWith({ kind: 'hidden' });

  const opened = createDocument();
  runtime.send({
    type: 'import',
    text: encodeDocument(snapshotDocument(opened.layers, opened.active.id, defaultCamera()))
  });
  await waitFor(() => selections().length === 2);
  expect(selections()[1]).toMatchObject({ selection: { selected: false } });
});

it('finds the layers painted under a point of the canvas, without touching the history', async () => {
  const paint = defineDocumentEdit({
    id: 'paint-tile',
    parse: (input: unknown) => input as string,
    async run({ active }, key) {
      return {
        changes: [{ layerId: active!.id, key, before: undefined, after: new Uint8Array(TILE_BYTES).fill(200) }]
      };
    }
  });
  const { runtime, document, events, waitFor } = await start({ edits: [paint] });
  runtime.send(paint.command('0,0'));
  await waitFor(() => document.active.tiles.size === 1);
  const id = document.active.id;
  const { revision } = document;
  // The view's middle is the drawing's origin, the corner of the painted tile.
  runtime.send({ type: 'layers-at', requestId: 'on', point: { x: 138, y: 138 } });
  runtime.send({ type: 'layers-at', requestId: 'off', point: { x: 100, y: 100 } });
  await waitFor(() => events.filter((event) => event.type === 'layers-found').length === 2);
  expect(events.filter((event) => event.type === 'layers-found')).toEqual([
    { type: 'layers-found', requestId: 'on', result: { ok: true, value: [id] } },
    { type: 'layers-found', requestId: 'off', result: { ok: true, value: [] } }
  ]);
  expect(document.revision).toBe(revision);
});

it('lists and reads the tile versions a live viewer lacks, and a viewer applies them outside history', async () => {
  const paint = defineDocumentEdit({
    id: 'paint-tile',
    parse: (input: unknown) => input as string,
    async run({ active }, key) {
      return {
        changes: [{ layerId: active!.id, key, before: undefined, after: new Uint8Array(TILE_BYTES).fill(200) }]
      };
    }
  });
  const author = await start({ edits: [paint] });
  author.runtime.send(paint.command('0,0'));
  author.runtime.send(paint.command('9,9'));
  await author.waitFor(() => author.document.active.tiles.size === 2);
  author.runtime.send({
    type: 'live-list',
    requestId: 'a',
    region: { left: 0, top: 0, width: 512, height: 512 },
    limit: 10
  });
  await author.waitFor(() => author.events.some((event) => event.type === 'live-listed'));
  const listed = author.events.find((event) => event.type === 'live-listed');
  if (listed?.type !== 'live-listed' || !listed.result.ok) throw new Error('No listing');
  // Only the tile inside the region.
  expect(listed.result.value.tiles.map(({ key }) => key)).toEqual(['0,0']);
  author.runtime.send({ type: 'live-read', requestId: 'b', versions: [listed.result.value.tiles[0]!.version, 'gone'] });
  await author.waitFor(() => author.events.some((event) => event.type === 'live-tiles'));
  const read = author.events.find((event) => event.type === 'live-tiles');
  if (read?.type !== 'live-tiles' || !read.result.ok) throw new Error('No tiles');
  expect(read.result.value).toHaveLength(1);

  const viewer = await start();
  const { layers, activeId, linearBlending } = listed.result.value;
  viewer.runtime.send({
    type: 'live-apply',
    state: {
      layers,
      activeId,
      linearBlending,
      tiles: [{ layerId: activeId, key: '0,0', bytes: read.result.value[0]!.bytes }]
    }
  });
  await viewer.waitFor(() => viewer.document.active.id === activeId && viewer.document.active.tiles.has('0,0'));
  const shown = viewer.document.active.tiles.get('0,0')!;
  const pixels = unpackTile(shown instanceof Uint8Array ? shown : await viewer.storage.read(shown));
  expect([...pixels.slice(0, 4)]).toEqual([200, 200, 200, 200]);
  expect(viewer.document.state().canUndo).toBe(false);
  expect(viewer.renderer.restore).toHaveBeenCalled();

  // A cleared tile goes away.
  viewer.runtime.send({
    type: 'live-apply',
    state: { layers, activeId, linearBlending, tiles: [{ layerId: activeId, key: '0,0', bytes: null }] }
  });
  await viewer.waitFor(() => !viewer.document.active.tiles.has('0,0'));
});

it('sends layer thumbnails while asked for, again after edits, and stops when asked to', async () => {
  // Node has no canvas to encode PNGs with.
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext() {
        return { putImageData() {} };
      }

      async convertToBlob() {
        return new Blob(['png']);
      }
    }
  );
  vi.stubGlobal('ImageData', class {});
  try {
    const paint = defineDocumentEdit({
      id: 'paint-tile',
      parse: (input: unknown) => input as string,
      async run({ active }, key) {
        return {
          changes: [{ layerId: active!.id, key, before: undefined, after: new Uint8Array(TILE_BYTES).fill(200) }]
        };
      }
    });
    const { runtime, document, events, waitFor } = await start({ edits: [paint], observers: [layerThumbnailObserver] });
    const thumbnails = () => events.filter((event) => event.type === 'layer-thumbnails');
    runtime.send({ type: 'layer-thumbnails', size: 48 });
    await waitFor(() => thumbnails().length === 1);
    const layerId = document.active.id;
    expect(thumbnails()[0]).toMatchObject({
      frame: { left: -128, top: -128, width: 256, height: 256 },
      layerIds: [layerId],
      thumbnails: [{ layerId, width: 48, height: 48 }]
    });

    runtime.send(paint.command('1,0'));
    await waitFor(() => thumbnails().length === 2);
    expect(thumbnails()[1]).toMatchObject({
      frame: { left: 256, top: 0, width: 256, height: 256 },
      thumbnails: [{ layerId, width: 48, height: 48 }]
    });

    runtime.send({ type: 'layer-thumbnails' });
    runtime.send(paint.command('2,0'));
    await waitFor(() => document.active.tiles.size === 2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(thumbnails()).toHaveLength(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('reports a command for an omitted observer and continues processing commands', async () => {
  const paint = await start();
  paint.runtime.send({ type: 'layer-thumbnails', size: 48 });
  await paint.waitFor(() => paint.events.some((event) =>
    event.type === 'error' && event.message.includes('No document observer')
  ));
  await stop(paint);
});

/** Disposes a runtime gracefully, saving its document. */
async function stop({ send, events, waitFor }: Awaited<ReturnType<typeof start>>) {
  send({ type: 'dispose' });
  await waitFor(() => events.some((event) => event.type === 'disposed'));
}

function receiptsFrom(events: readonly PaintEvent[]) {
  return events.flatMap((event) => event.type === 'receipt' ? [event.receipt] : []);
}

function beginPixelStroke(): Extract<PaintRuntimeCommand, { type: 'begin' }> {
  return { type: 'begin', brush: defaultBrush(), samples: [{ x: 0, y: 0, pressure: 1, time: 0 }] };
}

function pixelStroke(): BrushEngine {
  return ({ layer }) => ({
    add: async () => {}, preview() {}, cancel() {},
    finish: async () => [{ layerId: layer.id, key: '0,0', before: undefined, after: new Uint8Array(TILE_BYTES).fill(255) }]
  });
}

function receiptPreview() {
  return defineDocumentEdit({
    id: 'receipt-preview',
    parse: (input: unknown) => input as 'tile' | 'floating' | 'commit-and-preview' | 'noop' | 'confirm-unchanged',
    async run({ active, floating, preview, revision }, command) {
      if (command === 'confirm-unchanged') {
        await floating.clear();
        return { changes: [], noopReason: 'No movement.' };
      }

      if (command === 'tile') {
        preview.show([{ layerId: active!.id, key: '0,0', pixels: new Uint8Array(TILE_BYTES).fill(128) }]);
        return { changes: [], reply: { revision } };
      }

      if (command !== 'noop') {
        floating.show({
          layerId: active!.id, bounds: { left: 0, top: 0, right: 1, bottom: 1 }, pixels: new Uint8Array(4),
          matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], interpolation: 'smooth'
        });
      }

      return { changes: command === 'commit-and-preview'
        ? [{ layerId: active!.id, key: '0,0', before: undefined, after: new Uint8Array(TILE_BYTES).fill(255) }]
        : [] };
    }
  });
}

/**
 * Starts a runtime with volatile storage and a renderer double, then waits until it is ready. Runtimes sharing
 * `openStorage` share their documents by storage name.
 */
const strokeEffect: LayerEffect = {
  kind: 'stroke', blend: 'normal', opacity: 1, color: [9, 9, 9], position: 'outside', size: 2, replaces: true
};

/** A hard shadow of half black, 20 pixels down. */
const shadowEffect: LayerEffect = {
  kind: 'dropShadow', blend: 'normal', opacity: 128 / 255, color: [0, 0, 0], angle: 90, globalLight: false, distance: 20,
  spread: 0, size: 0, noise: 0, smoothContour: false, knockedOut: true
};

async function start(
  options: {
    features?: readonly DocumentFeature[];
    edits?: readonly DocumentEdit[];
    observers?: PaintModules['observers'];
    openStorage?: ReturnType<typeof createMemoryStorage>;
    debugBridge?: boolean;
    engine?: BrushEngine;
    generation?: number;
    presentFrames?: boolean;
    subscribeMilestones?: boolean;
    intentReplay?: IntentReplayHooks;
    onRendererStart?: (epoch: number, lose: Parameters<PaintModules['renderer']>[1]) => void;
  } = {}
) {
  const openStorage = options.openStorage ?? createMemoryStorage();
  const events: PaintEvent[] = [];
  const milestones: EditMilestone[] = [];
  const traffic: PaintConnectionEvent[] = [];
  let document!: ReturnType<typeof createDocument>;
  const renderer = createRendererDouble();
  let deviceLost: Parameters<PaintModules['renderer']>[1];
  let epoch = 0;

  let storage!: PaintStorage & {
    save: ReturnType<typeof vi.fn<PaintStorage['save']>>;
    saveView: ReturnType<typeof vi.fn<PaintStorage['saveView']>>;
    read: ReturnType<typeof vi.fn<PaintStorage['read']>>;
    close: ReturnType<typeof vi.fn<PaintStorage['close']>>;
  };
  const modules: PaintModules = {
    document: (options) => document = createDocument(options),
    resources: () => createBrushResources(),
    storage: async (name) => {
      const inner = await openStorage(name);
      storage = { ...inner, save: vi.fn(inner.save), saveView: vi.fn(inner.saveView), read: vi.fn(inner.read), close: vi.fn(inner.close) };
      return storage;
    },
    renderer: async (_canvas, onLost, config) => {
      deviceLost = onLost;
      options.onRendererStart?.(++epoch, onLost);
      if (options.presentFrames) {
        renderer.render.mockImplementation(async (_layers, _camera, _size, _dpr, _exact, target) => {
          config?.onPresent?.(target as OffscreenCanvas);
        });
      }
      return renderer;
    },
    processors: options.engine ? { none: () => ({ add: (samples) => [...samples], preview: () => [], finish: () => [] }) } : {},
    engines: options.engine ? { none: options.engine } : {},
    selectEngine: () => 'none',
    selectProcessor: () => 'none',
    observers: options.observers,
    features: options.features ?? [],
    edits: options.edits ?? []
  };
  const runtime = createPaintRuntime(
    options.generation === undefined ? (event) => events.push(event) : {
      postEnvelope({ payload }) {
        traffic.push(payload);
        if (payload.type !== 'receipt' || 'receipt' in payload) {
          events.push(payload);
        }
      }
    },
    () => {},
    modules,
    {
      onMilestone: options.subscribeMilestones === false ? undefined : (event) => milestones.push(event),
      intentReplay: options.intentReplay
    }
  );
  // Tile codecs run on real (De)CompressionStream I/O that fake timers do not advance, so the budget is wall time:
  // a fixed tick count runs out before that I/O finishes on a busy CI runner.
  const waitFor = async (condition: () => boolean) => {
    const deadline = vi.getRealSystemTime() + 2000;
    while (!condition() && vi.getRealSystemTime() < deadline) {
      await vi.advanceTimersByTimeAsync(10);
    }

    expect(condition()).toBe(true);
  };
  const { generation } = options;
  let seq = 0;
  const send = (command: PaintRuntimeCommand) => {
    if (generation === undefined) {
      runtime.send(command);
    } else {
      runtime.receive(encodeRecordedPaintInput(command, generation, ++seq));
    }
  };
  if (generation !== undefined) {
    vi.stubGlobal('OffscreenCanvas', class {});
  }
  send({
    type: 'init', canvas: generation === undefined ? {} as OffscreenCanvas : new OffscreenCanvas(256, 256),
    size: { width: 256, height: 256 }, dpr: 1,
    debugBridge: options.debugBridge
  });
  await waitFor(() => events.some((event) => event.type === 'ready'));
  // Renderer start writes one full checkpoint; tests measure what happens afterwards.
  storage.save.mockClear();

  return {
    runtime, send, renderer, storage, document, events, milestones, traffic, waitFor,
    loseDevice: () => deviceLost('Device lost in test', gpuError('lost', 'Device lost in test'))
  };
}

it('ignores strokes and refuses pixel edits while a folder is active, saying so in its state', async () => {
  const probe = defineDocumentEdit({
    id: 'probe',
    parse: (input: unknown) => input,
    async run({ active }) {
      if (!active) throw new Error('Select a layer to fill.');
      return { changes: [] };
    }
  });
  const { runtime, document, events, waitFor } = await start({ edits: [probe] });
  const latestState = () => events.filter((event) => event.type === 'state').at(-1);
  const errors = () => events.filter((event) => event.type === 'error').map((event) => event.message);
  const sample = { x: 10, y: 10, pressure: 1, time: 0 };

  // On a raster layer a stroke starts, here failing for want of a registered brush engine.
  runtime.send({ type: 'begin', brush: defaultBrush(), samples: [sample] });
  await waitFor(() => errors().some((message) => message.includes('not registered')));

  runtime.send({ type: 'layer', action: { type: 'add-group' } });
  await waitFor(() => latestState()?.type === 'state' && latestState()!.document.nodes.length === 2);
  const state = latestState()!;
  expect(state.type === 'state' && state.document.activeId).toBe(document.activeId);
  expect(state.type === 'state' && state.document.activePaintable).toBe(false);

  const before = errors().length;
  runtime.send({ type: 'begin', brush: defaultBrush(), samples: [sample] });
  runtime.send({ type: 'end' });
  runtime.send({ type: 'selection', action: 'delete', layerId: document.activeId, layerRevision: document.layerRevision });
  await waitFor(() => errors().length === before + 1);
  expect(errors().at(-1)).toContain('Select a layer');
  runtime.send({ ...probe.command('x'), requestId: 'probe' });
  await waitFor(() => events.some((event) => event.type === 'edited'));
  expect(events.find((event) => event.type === 'edited')).toMatchObject({
    result: { ok: false, error: 'Select a layer to fill.' }
  });
  // The ignored stroke left nothing to undo but the folder.
  expect(document.state().historyStates).toHaveLength(2);
});

it('edits folders through layer commands, one undo step each, releasing deleted layers on the GPU', async () => {
  const openStorage = createMemoryStorage();
  const { runtime, renderer, document, storage, waitFor } = await start({ openStorage });
  const base = document.activeId;
  runtime.send({ type: 'layer', action: { type: 'group', ids: [base] } });
  await waitFor(() => document.activeNode.kind === 'group');
  const folder = document.activeId;
  runtime.send({ type: 'layer', action: { type: 'add', place: { parentId: folder, anchorId: base, side: 'above' } } });
  await waitFor(() => document.layers.length === 2);
  const inner = document.activeId;
  runtime.send({ type: 'layer', action: { type: 'add' } });
  await waitFor(() => document.layers.length === 3);
  runtime.send({ type: 'layer', action: { type: 'relocate', id: inner, parentId: null, side: 'below' } });
  await waitFor(() => document.nodes[0]!.id === inner);
  runtime.send({ type: 'undo' });
  await waitFor(() => document.node(inner)?.parentId === folder);

  runtime.send({ type: 'layer', action: { type: 'delete', id: folder } });
  await waitFor(() => !document.node(folder));
  expect(renderer.releaseLayer.mock.calls.map(([id]) => id).sort()).toEqual([base, inner].sort());
  runtime.send({ type: 'undo' });
  await waitFor(() => !!document.node(folder));

  runtime.send({ type: 'save' });
  await waitFor(() => storage.save.mock.calls.length > 0);
  const reopened = await start({ openStorage });
  expect(reopened.document.nodes.map((node) => [node.id, node.kind, node.parentId])).toEqual(
    document.nodes.map((node) => [node.id, node.kind, node.parentId])
  );
});

it('saves a layer change when overview preparation fails', async () => {
  const { runtime, renderer, storage, waitFor } = await start();
  renderer.prepareOverview.mockRejectedValueOnce(new Error('Lost device'));
  runtime.send({ type: 'layer', action: { type: 'add' } });
  await waitFor(() => storage.save.mock.calls.length > 0);
  expect(storage.save.mock.lastCall![0].layers).toHaveLength(2);
});

it('keeps state events free of diagnostics and publishes telemetry only while enabled, coalesced per task', async () => {
  const { runtime, renderer, events, waitFor } = await start({ debugBridge: true });
  const statsSpy = vi.spyOn(renderer, 'stats');
  const debugTilesSpy = vi.spyOn(renderer, 'debugTiles');
  const debugPagesSpy = vi.spyOn(renderer, 'debugPages');
  const states = () => events.filter((event) => event.type === 'state');
  const telemetries = () => events.filter((event) => event.type === 'telemetry');

  // By default telemetry is disabled: state events carry no diagnostic fields and renderer stats are skipped.
  expect(states().length).toBeGreaterThan(0);
  expect(telemetries()).toHaveLength(0);
  for (const state of states()) {
    for (const key of [
      'gpuBytes', 'residentTiles', 'renderMs', 'storage', 'rasterDraws',
      'readback', 'virtual', 'debugTiles', 'debugPages', 'debugPendingSaves', 'passTimings'
    ]) {
      expect(state).not.toHaveProperty(key);
    }
  }

  runtime.send({ type: 'debug', enabled: true });
  const beforeDebugStates = states().length;
  await waitFor(() => states().length > beforeDebugStates);
  expect(telemetries()).toHaveLength(0);
  expect(statsSpy).not.toHaveBeenCalled();
  expect(debugTilesSpy).not.toHaveBeenCalled();
  expect(debugPagesSpy).not.toHaveBeenCalled();

  // Enabling telemetry publishes diagnostics, coalescing multiple status emissions in one task.
  runtime.send({ type: 'telemetry', enabled: true });
  runtime.send({ type: 'watch-regions', regions: {} });
  runtime.send({ type: 'watch-regions', regions: {} });
  await Promise.resolve();
  expect(telemetries()).toHaveLength(1);
  expect(telemetries()[0]).toMatchObject({
    type: 'telemetry',
    gpuBytes: 0,
    residentTiles: 0,
    debugPendingSaves: 0,
    debugTiles: [],
    debugPages: [],
    rasterDraws: { preview: 0, committed: 0 }
  });
  expect(statsSpy).toHaveBeenCalledTimes(1);

  const profiling = renderer.setPassTiming.mock.lastCall?.[0];
  expect(profiling?.target()).toBeDefined();
  const passTimings = [{ pass: 'present-viewport', gpuMs: 0.18, cpuMs: 0.1 }];
  const { stats }: Pick<PaintRenderer, 'stats'> = renderer;
  statsSpy.mockReturnValue({ ...stats(), passTimings });
  profiling?.onSample();
  await Promise.resolve();
  expect(telemetries().at(-1)?.passTimings).toEqual(passTimings);

  // Disabling telemetry stops further diagnostic computation and publication.
  const count = telemetries().length;
  statsSpy.mockClear();
  runtime.send({ type: 'telemetry', enabled: false });
  expect(renderer.setPassTiming).toHaveBeenLastCalledWith(undefined);
  const beforeWatchStates = states().length;
  runtime.send({ type: 'watch-regions', regions: {} });
  expect(states().length).toBeGreaterThan(beforeWatchStates);
  await Promise.resolve();
  expect(telemetries()).toHaveLength(count);
  expect(statsSpy).not.toHaveBeenCalled();
});

it('reports the active stroke transaction on state and clears it after end', async () => {
  const { runtime, events, waitFor } = await start({
    engine: () => ({
      async add() {},
      preview() {},
      finish: async () => [],
      cancel() {}
    })
  });
  const states = () => events.filter((event) => event.type === 'state');

  expect(states().at(-1)?.transaction).toBeUndefined();

  runtime.send({
    type: 'begin',
    brush: { ...defaultBrush(), stroke: { ...defaultBrush().stroke, mode: 'none' } },
    samples: [{ x: 10, y: 10, pressure: 1, time: 1 }]
  });
  await waitFor(() => states().at(-1)?.transaction !== undefined);
  expect(states().at(-1)?.transaction).toEqual({ opId: 1, kind: 'stroke' });

  runtime.send({ type: 'end' });
  await waitFor(() => states().at(-1)?.transaction === undefined);
  expect(states().at(-1)).not.toHaveProperty('transaction');
});

it('reports top-level folder status and missingTiles on state without telemetry', async () => {
  const folder = { name: 'Sketch', access: 'prompt' as const, writing: false, pending: 0 };
  const openStorage = async () => {
    const base = await createMemoryStorage()('folder-test');
    return {
      ...base,
      folder: {
        save: async () => {},
        open: async () => { throw new Error('unused'); },
        unlink: async () => false,
        access: async () => false,
        detach: () => {},
        idle: async () => {},
        status: () => folder
      },
      stats: () => ({ ...base.stats(), missingTiles: 3 })
    };
  };
  const { events } = await start({ openStorage });
  const latest = events.findLast((event) => event.type === 'state');
  expect(latest).toMatchObject({ folder, missingTiles: 3 });
  expect(events.some((event) => event.type === 'telemetry')).toBe(false);
});

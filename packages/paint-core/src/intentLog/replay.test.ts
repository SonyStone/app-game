// @vitest-environment node
import { createBrushResources } from '@app-game/abr-paint/resources';
import { afterEach, expect, it, vi } from 'vitest';
import { createRendererDouble } from '../../tests/fixtures/rendererDouble';
import { pixelIntentTape, pixelTapeRect, pixelTapeRgba } from '@app-game/paint-core/testing/pixelIntentTape';
import { brushRgb, defaultBrush, TILE_SIZE, type Dab, type Sample } from '../brush';
import { defaultCamera, screenToWorld } from '../camera';
import type { BrushEngine, PaintModules, PaintRenderer } from '../composition/contracts';
import { roundBrush } from '../composition/roundBrushEngine';
import { defineDocumentEdit } from '../composition/documentEdit';
import { createMemoryStorage } from '../composition/memoryStorage';
import { symmetryFeature } from '../composition/symmetryFeature';
import { createDocument } from '../document';
import { writePaintFile } from '../paintFile';
import { createPaintRuntime } from '../paintRuntime';
import { encodeRecordedPaintInput, type PaintConnectionEvent, type PaintRuntimeCommand } from '../protocol';
import { wholeSelection } from '../selectionMask';
import { encodeDocument, snapshotDocument } from '../storage';
import { createRawProcessor } from '../strokeProcessors';
import { defaultPaintSymmetry } from '../symmetry';
import { compressTile } from '../tileCodec';
import { documentHash } from '../tileHash';
import { packTile, TILE_BYTES, unpackTile, type TileData } from '../tilePixels';
import { createIntentClock } from './clock';
import { createIntentCapture } from './capture';
import { replayPaintIntents } from './replay';
import { maxIntentTapeBytes, parseIntentTape } from './tape';

afterEach(() => vi.unstubAllGlobals());

it.each([1, 2] as const)('presents the shared pixel fixture byte for byte with tape engine %i', async (version) => {
  vi.stubGlobal('OffscreenCanvas', class {});
  const dabs: Dab[] = [];
  const replay = await replayPaintIntents(await pixelIntentTape(version), {
    document: createDocument, storage: createMemoryStorage(), resources: createBrushResources,
    renderer: async (_canvas, _lost, options) => {
      const begin = vi.fn<PaintRenderer['begin']>();
      const readTile = async (tile: TileData) =>
        unpackTile(tile instanceof Uint8Array ? tile : await options!.readTile!(tile));
      // This fixture uses opaque, unmasked layers. Read the top visible raster at the requested screen pixels.
      const readDebugPresented: NonNullable<PaintRenderer['readDebugPresented']> = async (layers, camera, size, dpr, rect) => {
        const { x, y, width, height } = rect ?? pixelTapeRect;
        const layer = layers.filter(({ visible }) => visible).at(-1);
        const tile = layer?.tiles.get('0,0');
        if (!tile) {
          throw new Error('No visible tile reached the renderer double.');
        }

        const rgba = await readTile(tile);
        const data = new Uint8ClampedArray(width * height * 4);
        for (let row = 0; row < height; row++) {
          for (let col = 0; col < width; col++) {
            const point = screenToWorld({ x: (x + col + 0.5) / dpr, y: (y + row + 0.5) / dpr }, camera, size);
            const offset = (Math.floor(point.y) * TILE_SIZE + Math.floor(point.x)) * 4;
            data.set(rgba.subarray(offset, offset + 4), (row * width + col) * 4);
          }
        }

        return { width, height, data };
      };
      return createRendererDouble({
        begin,
        async paint(marks: Dab[]) { dabs.push(...marks); },
        async finish() {
          const [layer, brush, solver] = begin.mock.lastCall!;
          expect(solver).toBe('round');
          const key = '0,0';
          const before = layer.tiles.get(key)!;
          const rgba = await readTile(before);
          for (const dab of dabs) {
            // The fixture's one-pixel hard stamp is centered exactly on a pixel.
            const offset = (Math.floor(dab.y) * TILE_SIZE + Math.floor(dab.x)) * 4;
            rgba.set([...brushRgb(brush.color).map((channel) => channel * 255), 255], offset);
          }
          return [{ layerId: layer.id, key, before, after: packTile(rgba) }];
        },
        readDebugPresented
      });
    },
    edits: [], features: [symmetryFeature], processors: { none: createRawProcessor }, engines: { round: roundBrush.engine },
    selectProcessor: () => 'none', selectEngine: () => 'round'
  }, new OffscreenCanvas(32, 32), { presented: pixelTapeRect });

  expect(dabs).toEqual([{ x: 13.5, y: 15.5, radius: 0.5, flow: 1 }]);
  expect(replay.presented).toMatchObject(pixelTapeRect);
  expect([...Buffer.from(replay.presented!.data, 'base64')]).toEqual(pixelTapeRgba);
});

it('marks a tape incomplete before cloning a payload that exceeds the recording budget', async () => {
  const { clock } = createIntentClock();
  const capture = createIntentCapture(clock, { generation: 1, seq: 1 });
  const chunk = new Blob([new Uint8Array(1024 * 1024)]);
  const file = new Blob(Array(maxIntentTapeBytes / chunk.size).fill(chunk));
  const clone = vi.spyOn(globalThis, 'structuredClone');
  try {
    capture.admit(2, { type: 'import', file });
    expect(clone).not.toHaveBeenCalled();
    capture.stop();
    await expect(capture.exportTape()).rejects.toThrow('Paint intent capture is incomplete');
  } finally {
    clone.mockRestore();
  }
});

it('replays frozen contact plans and fails when the engine resolves a different solver', async () => {
  // The protocol still checks the canvas brand in Node; the renderer double never calls canvas methods.
  vi.stubGlobal('OffscreenCanvas', class {});
  const makeCanvas = () => new OffscreenCanvas(1, 1);
  const calls: { seed?: number; lod: number; view: unknown; adaptiveQuality?: boolean; samples: number[]; idle: number[] }[] = [];
  const marks: number[][] = [];
  const tipReads: Uint8Array[] = [];
  let executionMs = 0;
  let sourceRenderer = true;
  let solverId = 'round';
  const engine: BrushEngine = ({ layer, brush, renderer, resources, seed, lod, view, adaptiveQuality }) => {
    tipReads.push(resources.get('tip').pixels);
    renderer.begin(layer, brush, solverId);
    const observation = { seed, lod: lod ?? 0, view, adaptiveQuality, samples: [] as number[], idle: [] as number[] };
    let previews = 0;
    calls.push(observation);
    return {
      async add(samples) {
        observation.samples.push(...samples.map(({ time }) => time));
        await renderer.paint(samples.map(({ x, y }) => ({ x, y, radius: 1, flow: 1 })));
        if (sourceRenderer && samples.length === 16) {
          executionMs += 20;
        }
      },
      async idle(elapsed) {
        observation.idle.push(elapsed);
        return true;
      },
      preview() { previews++; },
      cancel() {},
      async finish() {
        const pixels = new Uint8Array(TILE_BYTES);
        pixels.set([(seed ?? 0) & 255, previews, observation.idle.length, 255]);
        return [{ layerId: layer.id, key: '0,0', before: layer.tiles.get('0,0'), after: pixels }];
      }
    };
  };
  const timeline = createIntentClock();
  const modules: PaintModules = {
    document: createDocument,
    renderer: async () => createRendererDouble({
      brushLod: () => sourceRenderer ? 5 : 1,
      paint: async (dabs: readonly { x: number }[]) => { marks.push(dabs.map(({ x }) => x)); },
      deviceLimits: { maxTextureDimension2D: 8192, maxTextureArrayLayers: 256 }
    }),
    storage: createMemoryStorage(),
    resources: createBrushResources,
    processors: { raw: createRawProcessor },
    engines: { test: engine },
    selectProcessor: () => 'raw',
    selectEngine: () => 'test',
    features: [symmetryFeature],
    edits: [defineDocumentEdit({
      id: 'preview',
      parse: (command) => command,
      async run({ active, preview }, command) {
        const pixels = new Uint8Array(TILE_BYTES).fill(112);
        const layerId = active!.id;
        if (command === 'begin') {
          preview.show([{ layerId, key: '1,0', pixels }]);
          return { changes: [] };
        }

        preview.clear();
        return { changes: [{ layerId, key: '1,0', before: undefined, after: pixels }] };
      }
    })]
  };
  const events: PaintConnectionEvent[] = [];
  const admitted: number[] = [];
  const source = createPaintRuntime({ postEnvelope: ({ payload }) => events.push(payload) }, () => {}, modules, {
    clock: {
      ...timeline.clock,
      now: () => timeline.clock.now() + executionMs,
      setTimeout: (run, delay) => timeline.clock.setTimeout(run, delay === 16 ? 19 : delay)
    },
    onAdmission: ({ seq }) => admitted.push(seq)
  });
  let seq = 0;
  const send = (command: PaintRuntimeCommand) => source.receive(encodeRecordedPaintInput(command, 41, ++seq));
  const sample = (time: number): Sample => ({ x: time, y: 0, pressure: 1, time });
  const begin = (time: number) => send({ type: 'begin', brush: defaultBrush(), samples: [sample(time)] });
  const probe = async (requestId: string, probe: Extract<PaintRuntimeCommand, { type: 'debug-probe' }>['probe']) => {
    send({ type: 'debug-probe', requestId, probe });
    const event = await next((event) => event.type === 'debug-probed' && event.requestId === requestId);
    if (event.type !== 'debug-probed' || !event.result.ok) {
      throw new Error(`Paint did not answer ${requestId}.`);
    }

    return event.result.value;
  };

  try {
    send({ type: 'init', canvas: makeCanvas(), size: { width: 256, height: 256 }, dpr: 1, debugBridge: true });
    await next(({ type }) => type === 'ready');
    source.receive(encodeRecordedPaintInput({ type: 'undo' }, 42, 200));
    source.receive(encodeRecordedPaintInput({ type: 'undo' }, 41, 1));
    send({ type: 'undo' });
    send(symmetryFeature.command({ ...defaultPaintSymmetry(), mode: 'vertical' }));
    await probe('start', { kind: 'start-intents' });
    send({ type: 'brush-resources', action: 'put', requestId: 'tip', resource: {
      id: 'tip', width: 2, height: 1, format: 'r8unorm', pixels: new Uint8Array([11, 19])
    } });
    begin(3);
    await next(() => calls.length === 1);
    await probe('active', { kind: 'settle', persisted: false });
    await timeline.advanceTo(19_000);
    expect(calls[0]?.idle).toEqual([19]);
    send({ type: 'end' });

    const layerRequestId = 'add-layer';
    send({ type: 'operation', requestId: layerRequestId, operation: { id: 'layer.action', params: { type: 'add' } } });
    begin(30);
    await next(() => calls.length === 2);
    send({ type: 'adaptive-quality', enabled: false });
    send({ type: 'view', camera: { ...defaultCamera(), zoom: 4, angle: 1, mirrored: true }, size: { width: 256, height: 256 }, dpr: 1 });
    const backlog = Array.from({ length: 17 }, (_, index) => sample(31 + index));
    send({ type: 'samples', samples: backlog, predicted: [sample(61)] });
    send({ type: 'samples', samples: [sample(32)], predicted: [] });
    send({ type: 'replace-stroke', samples: [sample(80)] });
    send({ type: 'replace-stroke', samples: [sample(40), sample(50)] });
    await probe('replaced', { kind: 'settle', persisted: false });
    await timeline.advanceTo(48_000);
    send({ type: 'end' });
    send(symmetryFeature.command({ ...defaultPaintSymmetry(), mode: 'horizontal' }));
    send({ type: 'replace-stroke', samples: [sample(90)] });
    const added = events.findLast((event) => event.type === 'state' && event.document.nodes.length === 2);
    if (added?.type !== 'state') {
      throw new Error('Paint did not report the new layer.');
    }

    send({ type: 'operation', requestId: 'opacity', operation: {
      id: 'layer.setOpacity', params: { id: added.document.activeId, opacity: 0.6 }
    } });
    expect(await next((event) => event.type === 'operated' && event.requestId === 'opacity')).toMatchObject({
      result: { ok: true, value: { status: 'committed' } }
    });

    send({ type: 'edit', edit: 'preview', command: 'begin', requestId: 'preview' });
    const preview = await next((event) => event.type === 'edited' && event.requestId === 'preview');
    if (preview.type !== 'edited' || preview.previewOpId === undefined) {
      throw new Error('Paint did not open a preview.');
    }

    send({ type: 'edit', edit: 'preview', command: 'apply', previewOpId: preview.previewOpId });

    const actual = await probe('hash', { kind: 'document-hash' });
    const tiles = await probe('tiles', { kind: 'layer-tile-hashes' });
    const exported = await probe('tape', { kind: 'export-intents' });
    if (exported.kind !== 'export-intents' || actual.kind !== 'document-hash' || tiles.kind !== 'layer-tile-hashes') {
      throw new Error('Received unexpected Paint probe replies.');
    }

    expect(admitted).toEqual(Array.from({ length: seq }, (_, index) => index + 1));
    const tape = parseIntentTape(JSON.parse(JSON.stringify(exported.tape)));
    expect(tape.header.ingress.lastOpId).toBe(2);
    expect(tape.header.revisions).toEqual({ document: 1, layer: 0 });
    expect(tape.header.ids).toHaveLength(1);
    expect(tape.header.deviceLimits?.maxTextureDimension2D).toBe(8192);
    expect(tape.header.progress).toContain(true);
    expect(Object.values(tape.header.resources).some(({ data }) => data === 'CxM=')).toBe(true);
    const packets = tape.body.flatMap((entry) => entry.kind === 'input' && typeof entry.message === 'object' &&
      entry.message !== null && 'type' in entry.message && entry.message.type === 'samples' ? [entry.seq] : []);
    expect(packets).toHaveLength(2);
    expect(tape.body.filter((entry) => entry.kind === 'dispatch' && packets.includes(entry.seq))).toHaveLength(1);
    const captured = calls.slice();
    expect(captured.map(({ samples }) => samples)).toEqual([[3], [30, ...backlog.map(({ time }) => time), 32], [40, 50]]);
    expect(captured.map(({ lod }) => lod)).toEqual([5, 5, 5]);
    expect(captured[2]?.seed).toBe(captured[1]?.seed);
    expect(captured[2]?.view).toEqual(captured[1]?.view);
    expect(captured[2]?.adaptiveQuality).toBe(true);
    expect(captured[2]?.idle).toEqual([]);
    expect(tipReads[2]).toBe(tipReads[1]);
    expect(marks.at(-1)).toEqual([40, -40, 50, -50]);
    const plans = tape.body.flatMap((entry) => entry.kind === 'input' && entry.stroke ? [entry.stroke] : []);
    expect(plans).toHaveLength(3);
    expect(tape.body.filter((entry) => entry.kind === 'input' && entry.stroke === null)).toHaveLength(1);
    expect(plans[1]).toEqual(plans[2]);
    expect(plans[2]).toMatchObject({ brushLod: 5, execution: {
      engineId: 'test', processorId: 'raw', solverId: 'round', resourceIds: ['tip'], documentRevision: 3,
      target: { type: 'pixels', id: tape.header.ids[0] }, features: { symmetry: { mode: 'vertical' } }
    } });

    sourceRenderer = false;
    const missingPlan = structuredClone(tape);
    const contact = missingPlan.body.find((entry) => entry.kind === 'input' && entry.stroke);
    if (contact?.kind !== 'input') {
      throw new Error('Paint did not record a contact plan.');
    }
    delete contact.stroke;
    await expect(replayPaintIntents(missingPlan, modules, makeCanvas()))
      .rejects.toThrow(`Missing Paint intent stroke plan at input ${contact.seq}.`);

    const legacyTape = structuredClone(tape);
    const layer = legacyTape.body.find((entry) => entry.kind === 'input' && typeof entry.message === 'object' &&
      entry.message !== null && 'requestId' in entry.message && entry.message.requestId === layerRequestId);
    if (layer?.kind !== 'input') {
      throw new Error('Paint did not record the layer operation.');
    }

    layer.message = { type: 'layer', action: { type: 'add' } };
    for (const [run, input] of [tape, legacyTape].entries()) {
      const replay = await replayPaintIntents(input, modules, makeCanvas());
      expect(replay.documentHash).toBe(actual.hash);
      expect(replay.tiles).toEqual(tiles.hashes);
      expect(calls.slice((run + 1) * captured.length)).toEqual(captured);
    }
    console.info(`[node paint intent] source and two replays: ${actual.hash}`);

    solverId = 'ribbon';
    await expect(replayPaintIntents(tape, modules, makeCanvas())).rejects.toThrow('Paint replay stroke plan drift');

    const corrupted = structuredClone(tape);
    corrupted.header.resources[corrupted.header.baseline]!.data = 'AAAA';
    await expect(replayPaintIntents(corrupted, modules, makeCanvas())).rejects.toThrow('Corrupt Paint intent resource');
  } finally {
    await source.terminate();
  }

  async function next(predicate: (event: PaintConnectionEvent) => boolean) {
    return vi.waitFor(async () => {
      await timeline.advanceTo(timeline.atUs);
      const event = events.find(predicate);
      expect(event).toBeDefined();
      return event!;
    });
  }
});

it('restores a nonempty checkpoint with undo history and carries imported and live tile bytes by digest', async () => {
  vi.stubGlobal('OffscreenCanvas', class {});
  const canvas = () => new OffscreenCanvas(1, 1);
  const storage = createMemoryStorage();
  const camera = { ...defaultCamera(), x: 4, y: 8, zoom: 2 };
  const persisted = await storage('recorded-intent-history');
  const drawing = createDocument();
  const layerId = drawing.activeId;
  const red = new Uint8Array(TILE_BYTES).fill(255);
  const blue = red.slice();
  blue.set([0, 0, 255, 255]);
  drawing.commit([{ layerId, key: '0,0', before: undefined, after: red }]);
  drawing.commit([{ layerId, key: '0,0', before: drawing.active.tiles.get('0,0'), after: blue }]);
  drawing.persist(persisted.capture);
  const snapshot = snapshotDocument(drawing.nodes, layerId, camera);
  const imported = await writePaintFile(snapshot, persisted.read);
  await persisted.save(snapshot, { version: 1, history: drawing.history() });
  await persisted.close();
  const modules: PaintModules = {
    document: createDocument, resources: createBrushResources, storage,
    renderer: async () => createRendererDouble(),
    features: [], edits: [], processors: {}, engines: {}, selectProcessor: () => 'none', selectEngine: () => 'none'
  };
  const events: PaintConnectionEvent[] = [];
  const runtime = createPaintRuntime({ postEnvelope: ({ payload }) => events.push(payload) }, () => {}, modules);
  let seq = 0;
  const send = (command: PaintRuntimeCommand) => runtime.receive(encodeRecordedPaintInput(command, 77, ++seq));
  const probe = async (probe: Extract<PaintRuntimeCommand, { type: 'debug-probe' }>['probe']) => {
    const requestId = `history-${seq}`;
    send({ type: 'debug-probe', requestId, probe });
    return vi.waitFor(() => {
      const event = events.find((event) => event.type === 'debug-probed' && event.requestId === requestId);
      if (event?.type !== 'debug-probed' || !event.result.ok) {
        throw new Error(`Unexpected reply to ${probe.kind}.`);
      }
      return event.result.value;
    });
  };

  try {
    send({ type: 'init', storageName: 'recorded-intent-history', canvas: canvas(), dpr: 1,
      size: { width: 64, height: 64 }, debugBridge: true });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'ready' }));
    await probe({ kind: 'start-intents', history: true });
    send({ type: 'undo' });
    const undone = await probe({ kind: 'document-hash' });
    const before = await probe({ kind: 'export-intents' });
    if (undone.kind !== 'document-hash' || before.kind !== 'export-intents') {
      throw new Error('Expected the captured baseline and its undo hash.');
    }
    expect(before.tape.header.restored).toBe(true);
    expect(before.tape.header.view.camera).toEqual(camera);
    expect((await replayPaintIntents(before.tape, modules, canvas())).documentHash).toBe(undone.hash);

    await probe({ kind: 'start-intents' });
    send({ type: 'import', file: imported });
    send({ type: 'live-apply', state: {
      layers: [{ id: layerId, name: 'Layer 1', visible: true, opacity: 1, blend: 'normal' }],
      activeId: layerId,
      linearBlending: true,
      tiles: [{ layerId, key: '0,0', bytes: await compressTile(packTile(red)) }]
    } });
    const after = await probe({ kind: 'export-intents' });
    if (after.kind !== 'export-intents') {
      throw new Error('Expected the tape after import and live apply.');
    }
    expect(after.tape.body.some((entry) => entry.kind === 'input' &&
      typeof entry.message === 'object' && entry.message !== null && 'state' in entry.message)).toBe(true);
    expect(after.tape.header.history).toEqual({ $paint: 'undefined' });
    expect(Object.keys(after.tape.header.resources).length).toBeGreaterThanOrEqual(3);
    expect((await replayPaintIntents(after.tape, modules, canvas())).documentHash).toBe(undone.hash);
  } finally {
    await runtime.terminate();
  }
});

it('replays a v1 contact with its ingress seed, LOD, feature boundary and old document hash', async () => {
  vi.stubGlobal('OffscreenCanvas', class {});
  const { clock } = createIntentClock();
  const capture = createIntentCapture(clock, { generation: 1, seq: 1 });
  const drawing = createDocument();
  const camera = defaultCamera();
  await capture.seal({
    snapshot: snapshotDocument(drawing.nodes, drawing.activeId, camera),
    read: async () => { throw new Error('The empty baseline has no tiles.'); },
    view: { camera, size: { width: 64, height: 64 }, dpr: 1 },
    revisions: { document: 0, layer: 0 }, tools: undefined, controls: undefined,
    deviceLimits: { maxTextureDimension2D: 4096, maxTextureArrayLayers: 256 }
  });
  const feature = { ...defaultPaintSymmetry(), mode: 'vertical' } as const;
  const commands: PaintRuntimeCommand[] = [
    { type: 'begin', seed: 73, lod: 4, brush: defaultBrush(), samples: [] },
    symmetryFeature.command(feature),
    { type: 'replace-stroke', samples: [] },
    { type: 'end' }
  ];
  for (const [i, command] of commands.entries()) {
    const seq = i + 2;
    capture.admit(seq, command);
    capture.dispatch(seq);
    capture.complete(seq);
  }
  capture.stop();
  const tape = await capture.exportTape();
  tape.header.engine = 1;
  delete tape.header.revisions;
  delete tape.header.featureInterruptsStroke;
  for (const entry of tape.body) {
    if (entry.kind === 'input') {
      delete entry.stroke;
    }
  }

  const pixels = new Uint8Array(TILE_BYTES);
  pixels.set([73, 4, 0, 255]);
  const engine = vi.fn<BrushEngine>(({ seed, lod, layer }) => ({
    add: async () => {}, preview() {}, cancel() {},
    finish: async () => {
      const tile = new Uint8Array(TILE_BYTES);
      tile.set([seed!, lod!, 0, 255]);
      return [{ layerId: layer.id, key: '0,0', before: undefined, after: tile }];
    }
  }));
  const replay = await replayPaintIntents(tape, {
    document: createDocument, storage: createMemoryStorage(), resources: createBrushResources,
    renderer: async () => createRendererDouble(), edits: [], features: [symmetryFeature],
    processors: { raw: createRawProcessor }, engines: { test: engine }, selectProcessor: () => 'raw', selectEngine: () => 'test'
  }, new OffscreenCanvas(1, 1));

  expect(engine).toHaveBeenCalledOnce();
  expect(engine.mock.calls[0]?.[0]).toMatchObject({ seed: 73, lod: 4 });
  drawing.commit([{ layerId: drawing.activeId, key: '0,0', before: undefined, after: pixels }]);
  expect(replay.documentHash).toBe(documentHash({ nodes: drawing.nodes, activeId: drawing.activeId,
    maskTarget: false, linearBlending: true, features: { symmetry: feature }, version: 1 }));
});

it.each([
  { title: 'rolls back the preview and hides its layer', mutation: 'hide', history: false },
  { title: 'rolls back the preview and undoes the last step', mutation: 'undo', history: true },
  { title: 'keeps the preview open when Undo has no history', mutation: 'undo', history: false }
] as const)('replays a legacy mutation that $title', async ({ mutation, history }) => {
  const drawing = createDocument();
  const { activeId } = drawing;
  const earlier = new Uint8Array(TILE_BYTES).fill(255);
  const preview = new Uint8Array(TILE_BYTES).fill(112);
  if (history) {
    drawing.commit([{ layerId: activeId, key: '0,0', before: undefined, after: earlier }]);
  }

  const hide = { type: 'update', id: activeId, patch: { visible: false } } as const;
  const result = await replayLegacyPreview(drawing, preview, mutation === 'hide'
    ? { type: 'layer', action: hide }
    : { type: 'undo' });

  // Model the outcome of the old handlers directly on the document, including whether Apply still has a preview.
  if (mutation === 'hide') {
    drawing.changeLayer(hide);
  } else if (history) {
    drawing.undo();
  } else {
    drawing.commit([{ layerId: activeId, key: '0,0', before: undefined, after: preview }]);
  }

  expect(result.documentHash).toBe(documentHash({
    nodes: drawing.nodes, activeId, maskTarget: false, linearBlending: drawing.linearBlending(), version: 1
  }));
});

it.each(['transform', 'localUndo', 'selection-outline'] as const)('replays raw Redo over an open %s preview', async (modal) => {
  const drawing = createDocument();
  drawing.changeLayer({ type: 'update', id: drawing.activeId, patch: { name: 'Redone' } });
  drawing.undo();
  const result = await replayLegacyPreview(drawing, previewPixels(), { type: 'redo' }, { modal });
  drawing.redo();
  expect(result.documentHash).toBe(legacyDocumentHash(drawing));
});

it.each([1, 2] as const)('replays a raw blending change over a Transform preview in engine %i', async (version) => {
  const drawing = createDocument();
  const result = await replayLegacyPreview(drawing, previewPixels(), { type: 'blending', linear: false }, { version });
  drawing.setLinearBlending(false);
  expect(result.documentHash).toBe(documentHash({
    nodes: drawing.nodes, activeId: drawing.activeId, maskTarget: false,
    linearBlending: false, features: drawing.features, version
  }));
});

it('replays raw history-source against the captured history and discards the preview', async () => {
  const drawing = createDocument();
  drawing.changeLayer({ type: 'update', id: drawing.activeId, patch: { name: 'Source' } });
  const id = drawing.latestHistoryId!;
  drawing.changeLayer({ type: 'update', id: drawing.activeId, patch: { name: 'Current' } });
  let replayed: typeof drawing | undefined;
  const result = await replayLegacyPreview(drawing, previewPixels(), { type: 'history-source', id }, {
    observeDocument: (document) => { replayed = document; }
  });
  drawing.selectHistorySource(id);
  expect(replayed?.historySourceSnapshot()).toEqual(drawing.historySourceSnapshot());
  expect(result.documentHash).toBe(legacyDocumentHash(drawing));
});

it('replays raw selection pixels at the recorded revision', async () => {
  const drawing = createDocument();
  const layerId = drawing.activeId;
  const pixels = new Uint8Array(TILE_BYTES).fill(255);
  drawing.commit([{ layerId, key: '0,0', before: undefined, after: pixels }]);
  const result = await replayLegacyPreview(drawing, previewPixels(), {
    type: 'selection', action: 'delete', layerId, revision: drawing.revision
  }, { select: true });
  drawing.commit([{ layerId, key: '0,0', before: pixels, after: undefined }]);
  expect(result.documentHash).toBe(legacyDocumentHash(drawing));
});

it('replays a raw feature change without closing the preview or advancing the legacy document revision', async () => {
  const drawing = createDocument();
  const pixels = previewPixels();
  const settings = { ...defaultPaintSymmetry(), mode: 'vertical' } as const;
  let replayed: typeof drawing | undefined;
  const result = await replayLegacyPreview(drawing, pixels, symmetryFeature.command(settings), {
    features: [symmetryFeature], observeDocument: (document) => { replayed = document; }
  });
  drawing.setFeature('symmetry', settings, true);
  drawing.commit([{ layerId: drawing.activeId, key: '0,0', before: undefined, after: pixels }]);
  expect(replayed?.revision).toBe(drawing.revision);
  expect(result.documentHash).toBe(legacyDocumentHash(drawing));
});

it('replays a raw portable import and clears the previous preview', async () => {
  const drawing = createDocument();
  const imported = createDocument();
  imported.changeLayer({ type: 'update', id: imported.activeId, patch: { name: 'Imported' } });
  imported.setLinearBlending(false);
  const text = encodeDocument(snapshotDocument(imported.nodes, imported.activeId, defaultCamera(), {}, false));
  const result = await replayLegacyPreview(drawing, previewPixels(), { type: 'import', text, requestId: 'import-1' });
  expect(result.documentHash).toBe(legacyDocumentHash(imported));
});

it.each([
  { type: 'history-source', id: 100 },
  { type: 'import', text: 'invalid JSON', requestId: 'import-1' }
] as const)('fails at the raw $type input when its handler cannot reproduce it', async (command) => {
  await expect(replayLegacyPreview(createDocument(), previewPixels(), command))
    .rejects.toThrow(`Paint replay could not reproduce raw ${command.type} at input 3`);
});

it('keeps raw replay admission isolated from a live runtime and refuses live layer edits during Transform', async () => {
  vi.stubGlobal('OffscreenCanvas', class {});
  const drawing = createDocument();
  const events: PaintConnectionEvent[] = [];
  const preview = legacyPreviewEdit(previewPixels(), 'transform', false);
  const runtime = createPaintRuntime((event) => events.push(event), () => {}, {
    ...legacyPreviewModules(preview), document: () => drawing
  });
  const command = { type: 'layer', action: { type: 'update', id: drawing.activeId, patch: { visible: false } } } as const;
  try {
    expect(() => runtime.receiveRecordedMutation(command, 9, 3)).toThrow('Recorded Paint mutations require a replay runtime.');
    runtime.send({ type: 'init', canvas: new OffscreenCanvas(1, 1), size: { width: 64, height: 64 }, dpr: 1 });
    runtime.send({ ...preview.command('begin'), requestId: 'preview' });
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: 'edited', requestId: 'preview', previewOpId: expect.any(Number) })));
    runtime.send(command);
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: 'error', message: expect.stringMatching(/transform/i) })));
    expect(drawing.activeLayer?.visible).toBe(true);
  } finally {
    await runtime.terminate();
  }
});

function previewPixels() {
  return new Uint8Array(TILE_BYTES).fill(112);
}

function legacyDocumentHash(drawing: ReturnType<typeof createDocument>) {
  return documentHash({ nodes: drawing.nodes, activeId: drawing.activeId, maskTarget: false,
    linearBlending: drawing.linearBlending(), features: drawing.features, version: 1 });
}

async function replayLegacyPreview(
  drawing: ReturnType<typeof createDocument>, pixels: Uint8Array, command: PaintRuntimeCommand,
  options: { modal?: 'transform' | 'localUndo' | 'selection-outline'; select?: boolean; features?: PaintModules['features'];
    version?: 1 | 2; observeDocument?: (document: ReturnType<typeof createDocument>) => void } = {}
) {
  vi.stubGlobal('OffscreenCanvas', class {});
  const storage = createMemoryStorage();
  const renderer = createRendererDouble();
  const { clock } = createIntentClock();
  const capture = createIntentCapture(clock, { generation: 9, seq: 1 });
  const camera = defaultCamera();
  const store = await storage('legacy-baseline');
  try {
    await capture.seal({
      snapshot: snapshotDocument(drawing.nodes, drawing.activeId, camera), read: store.read, history: drawing.history(),
      view: { camera, size: { width: 64, height: 64 }, dpr: 1 },
      revisions: { document: drawing.revision, layer: drawing.layerRevision },
      tools: undefined, controls: undefined, deviceLimits: renderer.deviceLimits
    });
  } finally {
    await store.close();
  }

  const preview = legacyPreviewEdit(pixels, options.modal ?? 'transform', options.select ?? false);
  const inputs = [preview.command('begin'), command, preview.command('apply')];
  for (const [index, input] of inputs.entries()) {
    const seq = index + 2;
    capture.admit(seq, input);
    capture.dispatch(seq);
    capture.complete(seq);
  }

  capture.stop();
  const tape = await capture.exportTape();
  tape.header.engine = options.version ?? 1;
  return replayPaintIntents(tape, {
    ...legacyPreviewModules(preview), storage, features: options.features ?? [],
    document(init) {
      const document = createDocument(init);
      options.observeDocument?.(document);
      return document;
    }
  }, new OffscreenCanvas(1, 1));
}

function legacyPreviewEdit(pixels: Uint8Array, modal: 'transform' | 'localUndo' | 'selection-outline', select: boolean) {
  return defineDocumentEdit({
    id: modal,
    modal,
    parse: (input) => input,
    async run({ active, preview, state }, phase) {
      const layerId = active!.id;
      if (phase === 'begin') {
        state.set(true);
        preview.show([{ layerId, key: '0,0', pixels }]);
        return { changes: [], ...(select ? { selection: wholeSelection } : {}) };
      }

      if (!state.get()) {
        return { changes: [] };
      }

      preview.clear();
      return { changes: [{ layerId, key: '0,0', before: active!.tiles.get('0,0'), after: pixels }] };
    }
  });
}

function legacyPreviewModules(preview: ReturnType<typeof legacyPreviewEdit>): PaintModules {
  return {
    document: createDocument, storage: createMemoryStorage(), resources: createBrushResources,
    renderer: async () => createRendererDouble(),
    edits: [preview], features: [], processors: {}, engines: {},
    selectProcessor: () => 'none', selectEngine: () => 'none'
  };
}

it('saves and disposes the live drawing while replay is opening its own renderer', async () => {
  vi.stubGlobal('OffscreenCanvas', class {});
  const canvas = () => new OffscreenCanvas(1, 1);
  const liveRenderer = createRendererDouble();
  const isolatedRenderer = createRendererDouble();
  let releaseRenderer!: () => void;
  const pendingRenderer = new Promise<void>((resolve) => { releaseRenderer = resolve; });
  const renderer = vi.fn(async () => liveRenderer).mockImplementationOnce(async () => liveRenderer)
    .mockImplementationOnce(async () => {
      await pendingRenderer;
      return isolatedRenderer;
    });
  const modules: PaintModules = {
    document: createDocument, resources: createBrushResources, storage: createMemoryStorage(), renderer,
    features: [], edits: [], processors: {}, engines: {}, selectProcessor: () => 'none', selectEngine: () => 'none'
  };
  const traffic: PaintConnectionEvent[] = [];
  const runtime = createPaintRuntime({ postEnvelope: ({ payload }) => traffic.push(payload) }, () => {}, modules);
  let seq = 0;
  const send = (command: PaintRuntimeCommand) => runtime.receive(encodeRecordedPaintInput(command, 15, ++seq));
  const probe = (requestId: string, probe: Extract<PaintRuntimeCommand, { type: 'debug-probe' }>['probe']) =>
    send({ type: 'debug-probe', requestId, probe });
  try {
    send({ type: 'init', canvas: canvas(), size: { width: 64, height: 64 }, dpr: 1, debugBridge: true });
    // Commands in the same ingress turn after start must be in the tape, including an inline view.
    probe('start', { kind: 'start-intents' });
    send({ type: 'view', camera: { ...defaultCamera(), x: 64 }, size: { width: 64, height: 64 }, dpr: 1 });
    send({ type: 'layer', action: { type: 'add' } });
    probe('export', { kind: 'export-intents' });
    const tape = await vi.waitFor(() => {
      const exported = traffic.find((event) => event.type === 'debug-probed' && event.requestId === 'export');
      if (exported?.type !== 'debug-probed' || !exported.result.ok || exported.result.value.kind !== 'export-intents') {
        throw new Error('The source tape is unavailable.');
      }
      return exported.result.value.tape;
    });
    expect(tape.header.view.camera.x).toBe(0);
    expect(tape.body).toContainEqual(expect.objectContaining({
      kind: 'input', message: expect.objectContaining({ type: 'view', camera: expect.objectContaining({ x: 64 }) })
    }));

    probe('replay', { kind: 'replay-intents', tape });
    await vi.waitFor(() => expect(renderer).toHaveBeenCalledTimes(2));
    send({ type: 'checkpoint' });
    await vi.waitFor(() => expect(traffic).toContainEqual({ type: 'checkpointed' }));
    send({ type: 'dispose' });
    await vi.waitFor(() => expect(traffic).toContainEqual({ type: 'disposed' }));
    expect(liveRenderer.destroy).toHaveBeenCalledOnce();
    releaseRenderer();
    await vi.waitFor(() => expect(isolatedRenderer.destroy).toHaveBeenCalledOnce());
    expect(traffic).not.toContainEqual(expect.objectContaining({
      type: 'debug-probed', requestId: 'replay', result: expect.objectContaining({ ok: true })
    }));
  } finally {
    releaseRenderer();
    await runtime.terminate();
  }
});

// @vitest-environment node
import { createBrushResources } from '@app-game/abr-paint/resources';
import { afterEach, expect, it, vi } from 'vitest';
import { createRendererDouble } from '../../tests/fixtures/rendererDouble';
import { defaultBrush, type Sample } from '../brush';
import type { BrushEngine, PaintModules } from '../composition/contracts';
import { createMemoryStorage } from '../composition/memoryStorage';
import { createDocument } from '../document';
import { createPaintRuntime } from '../paintRuntime';
import { encodePaintInput, type PaintConnectionEvent, type PaintRuntimeCommand } from '../protocol';
import { createRawProcessor } from '../strokeProcessors';
import { TILE_BYTES } from '../tilePixels';
import { createIntentClock } from './clock';
import { replayPaintIntents } from './replay';
import { parseIntentTape } from './tape';

afterEach(() => vi.unstubAllGlobals());

it('captures normalized v1 ingress and replays identical tile bytes, idle work and replacement seeds twice', async () => {
  // The protocol still checks the canvas brand in Node; the renderer double never calls canvas methods.
  vi.stubGlobal('OffscreenCanvas', class {});
  const makeCanvas = () => new OffscreenCanvas(1, 1);
  const calls: { seed: number | undefined; samples: number[]; idle: number[] }[] = [];
  const engine: BrushEngine = ({ layer, seed }) => {
    const observation = { seed, samples: [] as number[], idle: [] as number[] };
    calls.push(observation);
    return {
      async add(samples) { observation.samples.push(...samples.map(({ time }) => time)); },
      async idle(elapsed) {
        observation.idle.push(elapsed);
        return true;
      },
      preview() {},
      cancel() {},
      async finish() {
        const pixels = new Uint8Array(TILE_BYTES);
        pixels.set([(seed ?? 0) & 255, observation.samples.reduce((sum, time) => sum + time, 0), observation.idle.length, 255]);
        return [{ layerId: layer.id, key: '0,0', before: layer.tiles.get('0,0'), after: pixels }];
      }
    };
  };
  const timeline = createIntentClock();
  const modules: PaintModules = {
    document: createDocument,
    renderer: async () => createRendererDouble(),
    storage: createMemoryStorage(),
    resources: createBrushResources,
    processors: { raw: createRawProcessor },
    engines: { test: engine },
    selectProcessor: () => 'raw',
    selectEngine: () => 'test',
    features: [],
    edits: []
  };
  const events: PaintConnectionEvent[] = [];
  const admitted: number[] = [];
  const source = createPaintRuntime(() => {}, () => {}, modules, {
    clock: timeline.clock,
    postEnvelope: ({ payload }) => events.push(payload),
    onAdmission: ({ seq }) => admitted.push(seq)
  });
  let seq = 0;
  const send = (command: PaintRuntimeCommand) => source.receive(encodePaintInput(command, 41, ++seq));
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
    source.receive(encodePaintInput({ type: 'undo' }, 42, 200));
    source.receive(encodePaintInput({ type: 'undo' }, 41, 1));
    send({ type: 'brush-resources', action: 'put', requestId: 'tip', resource: {
      id: 'tip', width: 2, height: 1, format: 'r8unorm', pixels: new Uint8Array([11, 19])
    } });
    begin(3);
    await next(() => calls.length === 1);
    await probe('active', { kind: 'settle', persisted: false });
    await timeline.advanceTo(16_000);
    expect(calls[0]?.idle).toEqual([16]);
    send({ type: 'end' });

    send({ type: 'layer', action: { type: 'add' } });
    begin(30);
    send({ type: 'samples', samples: [sample(31)], predicted: [sample(61)] });
    send({ type: 'samples', samples: [sample(32)], predicted: [] });
    send({ type: 'replace-stroke', samples: [sample(80)] });
    send({ type: 'replace-stroke', samples: [sample(40), sample(50)] });
    await probe('replaced', { kind: 'settle', persisted: false });
    await timeline.advanceTo(48_000);
    send({ type: 'end' });
    const actual = await probe('hash', { kind: 'document-hash' });
    const tiles = await probe('tiles', { kind: 'layer-tile-hashes' });
    const exported = await probe('tape', { kind: 'export-intents' });
    if (exported.kind !== 'export-intents' || actual.kind !== 'document-hash' || tiles.kind !== 'layer-tile-hashes') {
      throw new Error('Received unexpected Paint probe replies.');
    }

    expect(admitted).toEqual(Array.from({ length: seq }, (_, index) => index + 1));
    const tape = parseIntentTape(JSON.parse(JSON.stringify(exported.tape)));
    expect(tape.header.ids).toHaveLength(1);
    expect(Object.values(tape.header.resources).some(({ data }) => data === 'CxM=')).toBe(true);
    const packets = tape.body.flatMap((entry) => entry.kind === 'input' && typeof entry.message === 'object' &&
      entry.message !== null && 'type' in entry.message && entry.message.type === 'samples' ? [entry.seq] : []);
    expect(packets).toHaveLength(2);
    expect(tape.body.filter((entry) => entry.kind === 'dispatch' && packets.includes(entry.seq))).toHaveLength(1);
    const captured = calls.slice();
    expect(captured.map(({ samples }) => samples)).toEqual([[3], [30, 31, 32], [40, 50]]);
    expect(captured[2]?.seed).toBe(captured[1]?.seed);
    expect(captured[2]?.idle).toEqual([]);

    for (let run = 0; run < 2; run++) {
      const replay = await replayPaintIntents(tape, modules, makeCanvas());
      expect(replay.documentHash).toBe(actual.hash);
      expect(replay.tiles).toEqual(tiles.hashes);
      expect(calls.slice((run + 1) * captured.length)).toEqual(captured);
    }
    console.info(`[node paint intent] source and two replays: ${actual.hash}`);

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

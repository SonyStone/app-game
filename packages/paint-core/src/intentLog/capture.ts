import type { Camera } from '../camera';
import type { PaintDocument, PaintStorage } from '../composition/contracts';
import { writePaintFile } from '../paintFile';
import type { PaintRuntimeCommand } from '../protocol';
import type { RuntimeClock } from '../runtime/context';
import type { SavedDocument } from '../storage';
import { createIntentEncoder, intentEngineVersion, type IntentEntry, type PaintIntentTape } from './tape';

type Init = Extract<PaintRuntimeCommand, { type: 'init' }>;
type Ingress = PaintIntentTape['header']['ingress'];
type CapturedEntry = Exclude<IntentEntry, { kind: 'input' }> |
  (Omit<Extract<IntentEntry, { kind: 'input' }>, 'message'> & { message: PaintRuntimeCommand });

/** Starts at v1 init. The init task seals the baseline before any queued edit can change it. */
export function createIntentCapture(clock: RuntimeClock, ingress: Ingress, init: Init) {
  const origin = clock.now();
  const seed = crypto.getRandomValues(new Uint32Array(1))[0]!;
  const encoder = createIntentEncoder();
  const body: CapturedEntry[] = [];
  const inputs = new Set<number>();
  const ids: string[] = [];
  const idleElapsedMs: number[] = [];
  let baseline: Omit<PaintIntentTape['header'], 'resources' | 'ids' | 'seed' | 'endUs' | 'idleElapsedMs'> | undefined;
  let failure: unknown;
  const atUs = () => Math.max(0, Math.round((clock.now() - origin) * 1000));

  return {
    admit,
    dispatch(seq: number) {
      if (inputs.has(seq)) {
        body.push({ kind: 'dispatch', seq, atUs: atUs() });
      }
    },
    complete(seq: number) {
      if (inputs.has(seq)) {
        body.push({ kind: 'complete', seq, atUs: atUs() });
      }
    },
    allocateId() {
      const id = crypto.randomUUID();
      ids.push(id);
      return id;
    },
    idleTimer(timer: number) { body.push({ kind: 'stroke-idle', timer, atUs: atUs() }); },
    idleElapsed(elapsed: number) { idleElapsedMs.push(elapsed); },
    seal,
    exportTape
  };

  /** Copies admitted data before the engine can merge samples, clear predictions or consume resources. */
  function admit(seq: number, message: PaintRuntimeCommand): PaintRuntimeCommand {
    if (message.type === 'init' || message.type === 'dispose' ||
        (message.type === 'debug-probe' && isIntentProbe(message.probe.kind))) {
      return message;
    }

    // Choose once at admission. Replacing a stroke keeps the seed in its existing engine context.
    if (message.type === 'begin' && message.seed === undefined) {
      message = { ...message, seed: strokeSeed(seed, seq) };
    }

    try {
      body.push({ kind: 'input', seq, atUs: atUs(), message: structuredClone(message) });
      inputs.add(seq);
    } catch (error) {
      failure ??= error;
    }

    return message;
  }

  async function seal({
    snapshot, read, camera, restored, history, tools
  }: {
    snapshot: SavedDocument;
    read: PaintStorage['read'];
    camera: Camera;
    restored: boolean;
    history?: ReturnType<PaintDocument['history']>;
    tools: unknown;
  }) {
    try {
      const file = await writePaintFile(snapshot, read);
      const historyData = history && await materializeHistory(history, read);
      baseline = {
        schema: 'paint-intents', version: 1, engine: intentEngineVersion,
        baseline: await encoder.binary(new Uint8Array(await file.arrayBuffer())),
        ingress, restored, view: { camera, dpr: init.dpr, size: init.size },
        history: await encoder.encode(historyData),
        tools: await encoder.encode(tools),
        historySource: await encoder.encode(init.historySource && await hydrate(init.historySource, read))
      };
    } catch (error) {
      failure ??= error;
    }
  }

  /** Export is an ordered fence. Use its ingress watermark to exclude commands arriving behind it. */
  async function exportTape(throughSeq: number, scenarioSeed?: number): Promise<PaintIntentTape> {
    if (failure) {
      throw new Error('Paint intent capture is incomplete.', { cause: failure });
    }
    if (!baseline) {
      throw new Error('The Paint intent baseline is still opening.');
    }

    const entries: IntentEntry[] = [];
    const allocated = ids.slice();
    const elapsed = idleElapsedMs.slice();
    const endUs = atUs();
    for (const item of body.slice()) {
      if ('seq' in item && item.seq >= throughSeq) {
        continue;
      }
      if (item.kind === 'input') {
        if (item.message.type === 'folder') {
          throw new Error('This Paint session used a local folder. Folder handles cannot be saved in an intent tape.');
        }

        entries.push({ ...item, message: await encoder.encode(item.message) });
      } else {
        entries.push(item);
      }
    }

    return {
      header: {
        ...baseline, seed: scenarioSeed ?? seed, endUs, ids: allocated, idleElapsedMs: elapsed, resources: encoder.manifest()
      },
      body: entries
    };
  }
}

/** Debug control messages never become part of an intent tape. */
export function isIntentProbe(kind: string) {
  return kind === 'export-intents' || kind === 'replay-intents';
}

/** Hash the ingress sequence into an independently reproducible uint32 seed. */
function strokeSeed(seed: number, seq: number) {
  const value = Math.imul(seed ^ seq, 0x9e3779b1);
  return (value ^ (value >>> 16)) >>> 0;
}

async function materializeHistory(history: ReturnType<PaintDocument['history']>, read: PaintStorage['read']) {
  // The .paint digest identifies the checkpoint. The loaded file has its own storage version IDs.
  const { checkpoint: _checkpoint, ...rest } = history;
  return hydrate(rest, read);
}

/** Replace storage-local tile references before crossing into another storage instance. */
async function hydrate(value: unknown, read: PaintStorage['read']): Promise<unknown> {
  if (value instanceof Map) {
    return new Map(await Promise.all([...value].map(async ([key, item]) => [key, await hydrate(item, read)] as const)));
  }
  if (Array.isArray(value)) {
    return Promise.all(value.map((item) => hydrate(item, read)));
  }
  if (!value || typeof value !== 'object' || value instanceof Uint8Array) {
    return value;
  }
  if ('storageId' in value && typeof value.storageId === 'string' &&
      'byteLength' in value && typeof value.byteLength === 'number') {
    return (await read({ storageId: value.storageId, byteLength: value.byteLength })).slice();
  }

  return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await hydrate(item, read)])));
}

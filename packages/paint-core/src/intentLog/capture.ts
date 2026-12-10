import type { PaintDocument, PaintRenderer, PaintStorage } from '../composition/contracts';
import { writePaintFile } from '../paintFile';
import type { PaintRuntimeCommand } from '../protocol';
import { canRecordOperation } from '../operations/documentOperations';
import type { RuntimeClock } from '../runtime/context';
import type { RuntimeInitialState } from '../runtime/middleware';
import { recordedStrokePlan, type StrokeExecutionPlan } from '../runtime/strokeExecutionPlan';
import type { SavedDocument } from '../storage';
import {
  createIntentEncoder, intentEngineVersion, maxIntentTapeBytes, type IntentEntry, type PaintIntentTape
} from './tape';

type Header = PaintIntentTape['header'];
type CapturedInput = Omit<Extract<IntentEntry, { kind: 'input' }>, 'message' | 'stroke'> & {
  message: PaintRuntimeCommand;
  stroke?: ReturnType<typeof recordedStrokePlan> | null;
};
type CapturedEntry = Exclude<IntentEntry, { kind: 'input' }> | CapturedInput;

/** Records one explicit session, starting at a queue watermark after the baseline has been sealed. */
export function createIntentCapture(clock: RuntimeClock, ingress: Header['ingress'], seed = 0) {
  const encoder = createIntentEncoder();
  const body: CapturedEntry[] = [];
  const inputs = new Map<number, CapturedInput>();
  const ids: string[] = [];
  const idleElapsedMs: number[] = [];
  const progress: boolean[] = [];
  let baseline: Omit<Header, 'resources' | 'ids' | 'seed' | 'endUs' | 'idleElapsedMs' | 'progress'> | undefined;
  let remaining = maxIntentTapeBytes - 8192;
  let failure: Error | undefined;
  let origin = clock.now();
  let stoppedAt: number | undefined;
  const atUs = () => Math.max(0, Math.round((clock.now() - origin) * 1000));

  return {
    admit,
    dispatch(seq: number) { fence(seq, 'dispatch'); },
    complete(seq: number) {
      fence(seq, 'complete');
      const input = inputs.get(seq);
      if (input && input.stroke === undefined) {
        input.stroke = null;
      }
      inputs.delete(seq);
    },
    stroke(seq: number, plan: StrokeExecutionPlan) {
      const input = inputs.get(seq);
      if (input && !failure) {
        try {
          const stroke = recordedStrokePlan(plan);
          reserve(stroke);
          input.stroke = stroke;
        } catch (error) {
          fail(error);
        }
      }
    },
    allocateId(id: string) { append(ids, id, 64); },
    idleTimer(timer: number) { append(body, { kind: 'stroke-idle', timer, atUs: atUs() }, 128); },
    idleElapsed(elapsed: number) { append(idleElapsedMs, elapsed, 32); },
    progress(draw: boolean) { append(progress, draw, 16); },
    seal,
    stop() {
      stoppedAt ??= atUs();
    },
    exportTape
  };

  /** Copies data before batching can merge samples or clear predictions. */
  function admit(seq: number, message: PaintRuntimeCommand) {
    if (failure || stoppedAt !== undefined || message.type === 'init' || message.type === 'dispose' ||
        (message.type === 'debug-probe' && isIntentProbe(message.probe.kind))) {
      return;
    }

    try {
      if (message.type === 'operation' && !canRecordOperation(message.operation)) {
        throw new Error('Local folder handles cannot be saved in an intent tape.');
      }
      charge(512);
      reserve(message);
      const input: CapturedInput = { kind: 'input', seq, atUs: atUs(), message: structuredClone(message) };
      body.push(input);
      if (message.type === 'begin' || message.type === 'replace-stroke') {
        inputs.set(seq, input);
      }
    } catch (error) {
      fail(error);
    }
  }

  async function seal({
    snapshot, read, view, tools, history, controls, deviceLimits, revisions
  }: {
    snapshot: SavedDocument;
    read: PaintStorage['read'];
    view: Header['view'];
    history?: ReturnType<PaintDocument['history']>;
    tools: unknown;
    controls: RuntimeInitialState['controls'];
    deviceLimits: PaintRenderer['deviceLimits'];
    revisions: NonNullable<Header['revisions']>;
  }) {
    try {
      // Charge metadata and resource bytes before cloning, hydration or base64 conversion.
      const file = await writePaintFile(snapshot, read, Math.floor(remaining / 4) * 3);
      charge(Math.ceil(file.size / 3) * 4 + 128);
      const historyData = history && await materializeHistory(history, read, reserve);
      reserve(tools);
      reserve(controls, 0, true);
      baseline = {
        schema: 'paint-intents', version: 1, engine: intentEngineVersion,
        baseline: await encoder.binary(new Uint8Array(await file.arrayBuffer())),
        ingress, restored: true, view, deviceLimits, revisions,
        history: await encoder.encode(historyData),
        featureInterruptsStroke: true,
        tools: await encoder.encode(tools),
        controls: await encoder.encode(await hydrate(controls, read)),
        historySource: await encoder.encode(undefined)
      };
      origin = clock.now();
    } catch (error) {
      fail(error);
      throw incomplete();
    }
  }

  /** Exports after the queue has stopped this capture at a complete dispatch. */
  async function exportTape(): Promise<PaintIntentTape> {
    if (failure) {
      throw incomplete();
    }
    if (!baseline || stoppedAt === undefined) {
      throw new Error('Stop the Paint intent recording before exporting it.');
    }

    const entries: IntentEntry[] = [];
    for (const item of body) {
      if (item.kind === 'input') {
        const { message, stroke, ...fence } = item;
        entries.push({ ...fence, message: await encoder.encode(message),
          ...(stroke !== undefined && { stroke: stroke && await encodeStrokePlan(stroke, encoder) }) });
      } else {
        entries.push(item);
      }
    }

    return {
      header: { ...baseline, seed, endUs: stoppedAt, ids, idleElapsedMs, progress, resources: encoder.manifest() },
      body: entries
    };
  }

  function fence(seq: number, kind: 'dispatch' | 'complete') {
    append(body, { kind, seq, atUs: atUs() }, 128);
  }

  function append<T>(items: T[], item: T, bytes: number) {
    if (failure || stoppedAt !== undefined) {
      return;
    }

    try {
      charge(bytes);
      items.push(item);
    } catch (error) {
      fail(error);
    }
  }

  function charge(bytes: number) {
    remaining -= bytes;
    if (remaining < 0) {
      throw new Error(`The Paint intent recording exceeded its ${maxIntentTapeBytes / 1048576} MiB budget.`);
    }
  }

  /** Conservative JSON bound, including escape expansion, binary references, and manifest entries. */
  function reserve(value: unknown, depth = 0, tileReferences = false) {
    if (depth > 64) {
      throw new Error('Paint intent data is nested too deeply.');
    }

    if (typeof value === 'string') {
      charge(2 + value.length * 6);
    } else if (value instanceof Blob || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
      const bytes = value instanceof Blob ? value.size : value.byteLength;
      charge(256 + Math.ceil(bytes / 3) * 4 + (value instanceof Blob ? value.type.length * 6 : 0));
    } else if (value instanceof Map) {
      charge(64);
      for (const [key, item] of value) {
        reserve(key, depth + 1, tileReferences);
        reserve(item, depth + 1, tileReferences);
      }
    } else if (Array.isArray(value)) {
      charge(16);
      for (const item of value) {
        reserve(item, depth + 1, tileReferences);
      }
    } else if (value && typeof value === 'object') {
      if (tileReferences && isStoredTile(value)) {
        charge(256 + Math.ceil(value.byteLength / 3) * 4);
        return;
      }
      charge(64);
      for (const key in value) {
        if (Object.hasOwn(value, key)) {
          reserve(key, depth + 1, tileReferences);
          reserve((value as Record<string, unknown>)[key], depth + 1, tileReferences);
        }
      }
    } else {
      charge(32);
    }
  }

  function fail(error: unknown) {
    failure ??= error instanceof Error ? error : new Error(String(error));
    body.length = 0;
    ids.length = 0;
    idleElapsedMs.length = 0;
    progress.length = 0;
    inputs.clear();
  }

  function incomplete() {
    return new Error(`Paint intent capture is incomplete. ${failure?.message ?? ''}`, { cause: failure });
  }
}

/** Uses the tape's binary codec for brush settings, including any embedded structured data. */
export async function encodeStrokePlan(
  { seed, brushLod, ...execution }: ReturnType<typeof recordedStrokePlan>,
  encoder: ReturnType<typeof createIntentEncoder>
) {
  return { seed, brushLod, execution: await encoder.encode(execution) };
}

/** Recording and replay controls never become tape input. */
export function isIntentProbe(kind: string) {
  return kind === 'start-intents' || kind === 'stop-intents' || kind === 'export-intents' || kind === 'replay-intents';
}

async function materializeHistory(
  history: ReturnType<PaintDocument['history']>, read: PaintStorage['read'],
  reserve: (value: unknown, depth: number, tileReferences: boolean) => void
) {
  // The .paint digest identifies the checkpoint. The loaded file has its own storage version IDs.
  const { checkpoint: _checkpoint, ...rest } = history;
  reserve(rest, 0, true);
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
  if (isStoredTile(value)) {
    return (await read(value)).slice();
  }

  return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await hydrate(item, read)])));
}

function isStoredTile(value: object): value is { storageId: string; byteLength: number } {
  return 'storageId' in value && typeof value.storageId === 'string' &&
    'byteLength' in value && typeof value.byteLength === 'number';
}

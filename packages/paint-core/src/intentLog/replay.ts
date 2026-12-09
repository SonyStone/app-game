import { createMemoryStorage } from '../composition/memoryStorage';
import type { PaintModules, PaintStorage } from '../composition/contracts';
import type { DebugProbe, DebugProbeReply, LayerTileHashes, PixelReadout, PixelRect } from '../debugProtocol';
import type { DocumentHistory } from '../document';
import { readPaintFile } from '../paintFile';
import { createPaintRuntime } from '../paintRuntime';
import { decodePaintInput, encodePaintInput, type PaintConnectionEvent, type PaintRuntimeCommand } from '../protocol';
import { toBase64, type EngineHandoff } from '../storage';
import type { RuntimeContext } from '../runtime/context';
import { isIntentProbe } from './capture';
import { createIntentClock } from './clock';
import { createIntentDecoder, parseIntentTape, type IntentEntry } from './tape';

type Init = Extract<PaintRuntimeCommand, { type: 'init' }>;

/** Committed hashes in document-plane order. The IDs identify corresponding layers and masks in the source tape. */
export type PaintIntentReplay = {
  documentHash: string;
  tiles: LayerTileHashes;
  presented?: PixelReadout;
  /** Base64 portable drawing, included only when requested. */
  document?: string;
  inputs: number;
};

/** The ordered runtime queue waits for these fences while a tape is driving it. */
export type IntentReplayHooks = {
  allocateId: () => string;
  queuedView: (seq: number) => boolean;
  beforeDispatch: (seq: number) => Promise<void> | undefined;
  afterDispatch: (seq: number) => void;
  idle: NonNullable<RuntimeContext['strokeIdle']>;
};

/** Replays in an isolated runtime using the host's renderer recipe and an in-memory drawing store. */
export async function replayPaintIntents(
  value: unknown,
  modules: PaintModules,
  canvas: Init['canvas'],
  options: { presented?: PixelRect; document?: boolean } = {}
): Promise<PaintIntentReplay> {
  const tape = parseIntentTape(value);
  const { header, body } = tape;
  const decoder = createIntentDecoder(header.resources);
  const baseline = new Blob([await decoder.binary(header.baseline)], { type: 'application/x-paint' });
  const history = await decoder.decode(header.history) as DocumentHistory | undefined;
  const tools = await decoder.decode(header.tools) as Init['tools'];
  const historySource = await decoder.decode(header.historySource) as Init['historySource'];
  const timeline = createIntentClock();
  const readInput = async (entry: Extract<IntentEntry, { kind: 'input' }>) => {
    const payload = await decoder.decode(entry.message);
    const decoded = decodePaintInput(payload, (type) => modules.observers?.some(({ id }) => id === type) ?? false);
    if (!decoded || decoded.seq !== undefined || decoded.command.type === 'init' ||
        decoded.command.type === 'dispose' || decoded.command.type === 'folder' ||
        (decoded.command.type === 'debug-probe' && isIntentProbe(decoded.command.probe.kind))) {
      throw new Error(`Invalid Paint intent input ${entry.seq}.`);
    }

    const command = decoded.command;
    // Keep the original queue fence for read-only probes without running another diagnostic readback.
    const message: PaintRuntimeCommand = command.type === 'debug-probe' &&
      command.probe.kind !== 'settle' && command.probe.kind !== 'inject-fault'
      ? { type: 'receipts', hash: false }
      : command;
    return { ...entry, message };
  };
  // A malformed resource or command fails before the renderer or queue is created.
  const schedule = await Promise.all(body.map((entry) => entry.kind === 'input' ? readInput(entry) : entry));
  const fences = new Map(body.flatMap((entry) => entry.kind === 'dispatch' ? [[entry.seq, makeFence()] as const] : []));
  const ingress = header.ingress;
  const finalSeq = schedule.reduce((max, entry) => 'seq' in entry ? Math.max(max, entry.seq) : max, ingress.seq);
  let seq = finalSeq;
  let nextId = 0;
  let nextIdle = 0;
  let nextIdleElapsed = 0;
  const idleTimers = new Map<number, ReturnType<typeof makeIdleTimer>>();
  let mismatch: Error | undefined;
  let eventListener: ((event: PaintConnectionEvent) => void) | undefined;
  const memory = createMemoryStorage();
  const runtime = createPaintRuntime(receiveEvent, () => {}, {
    ...modules,
    // Observer output is external to the drawing. Preserve command admission, without waiting for UI thumbnails.
    observers: modules.observers?.map(({ id }) => ({ id, open: () => ({ receive() {}, changed() {}, dispose() {} }) })),
    async storage(name) {
      return replayStorage(await memory(name), baseline, header.restored, history);
    }
  }, {
    clock: timeline.clock,
    postEnvelope: ({ payload }) => receiveEvent(payload),
    intentReplay: {
      idle: {
        setTimeout(run) {
          const id = ++nextIdle;
          const timer = idleTimers.get(id) ?? makeIdleTimer();
          idleTimers.set(id, timer);
          timer.resolve(run);
          return id;
        },
        clearTimeout(id) {
          if (typeof id === 'number') {
            idleTimers.delete(id);
          }
        },
        elapsed() {
          const value = header.idleElapsedMs[nextIdleElapsed++];
          if (value === undefined) {
            mismatch ??= new Error('Paint replay ran an unexpected stroke idle tick.');
            throw mismatch;
          }
          return value;
        }
      },
      allocateId() {
        const id = header.ids[nextId++];
        if (id === undefined) {
          mismatch ??= new Error('Paint replay allocated an unexpected layer or mask ID.');
          throw mismatch;
        }
        return id;
      },
      queuedView: (seq) => fences.has(seq),
      beforeDispatch(seq) {
        const fence = fences.get(seq);
        if (fence) {
          fence.arrived.resolve();
          return fence.permit.promise;
        }
        if (seq > ingress.seq && seq <= finalSeq) {
          mismatch ??= new Error(`Paint replay dispatched input ${seq} outside its recorded batch.`);
          throw mismatch;
        }
      },
      afterDispatch(seq) { fences.get(seq)?.complete.resolve(); }
    }
  });

  try {
    await exchange({
      type: 'init', canvas, size: header.view.size, dpr: header.view.dpr,
      debugBridge: true, tools, historySource, storageName: `intent-replay-${crypto.randomUUID()}`
    }, ingress.seq, (event) => event.type === 'ready' ? true : undefined);

    let inputs = 0;
    for (const entry of schedule) {
      await timeline.advanceTo(entry.atUs);
      switch (entry.kind) {
        case 'input':
          send(entry.message, entry.seq);
          inputs++;
          break;
        case 'dispatch': {
          const fence = fences.get(entry.seq)!;
          await wait(fence.arrived.promise, `dispatch ${entry.seq}`);
          fence.permit.resolve();
          break;
        }
        case 'complete':
          await wait(fences.get(entry.seq)!.complete.promise, `completion ${entry.seq}`);
          break;
        case 'stroke-idle': {
          const timer = idleTimers.get(entry.timer) ?? makeIdleTimer();
          idleTimers.set(entry.timer, timer);
          const run = await wait(timer.promise, `stroke idle timer ${entry.timer}`);
          if (idleTimers.delete(entry.timer)) {
            run();
          }
          break;
        }
      }
    }

    await timeline.advanceTo(header.endUs);
    if (nextId !== header.ids.length) {
      throw new Error(`Paint replay used ${nextId} of ${header.ids.length} recorded layer and mask IDs.`);
    }

    const { hash: documentHash } = await probe({ kind: 'document-hash' });
    if (nextIdleElapsed !== header.idleElapsedMs.length) {
      throw new Error('Paint replay did not consume all recorded stroke idle ticks.');
    }
    const { hashes: tiles } = await probe({ kind: 'layer-tile-hashes' });
    const presented = options.presented && (await probe({ kind: 'presented-pixels', rect: options.presented })).pixels;
    const document = options.document && await exchange(
      { type: 'download', requestId: 'intent-export' }, ++seq,
      (event) => event.type === 'download' && event.requestId === 'intent-export' ? event.blob : undefined
    );
    return {
      documentHash, tiles, inputs,
      ...(presented && { presented }),
      ...(document && { document: toBase64(new Uint8Array(await document.arrayBuffer())) })
    };
  } finally {
    for (const fence of fences.values()) {
      fence.permit.resolve();
    }
    mismatch = undefined;
    await wait(runtime.terminate(), 'shutdown');
  }

  function send(command: PaintRuntimeCommand, sequence: number) {
    runtime.receive(encodePaintInput(command, ingress.generation, sequence));
  }

  function receiveEvent(event: PaintConnectionEvent) {
    eventListener?.(event);
  }

  async function probe<Kind extends DebugProbe['kind']>(probe: Extract<DebugProbe, { kind: Kind }>) {
    const requestId = `intent-probe-${seq + 1}`;
    return exchange({ type: 'debug-probe', requestId, probe }, ++seq, (event) => {
      if (event.type === 'debug-probed' && event.requestId === requestId) {
        if (!event.result.ok) {
          throw new Error(event.result.error);
        }
        if (event.result.value.kind === probe.kind) {
          return event.result.value as Extract<DebugProbeReply, { kind: Kind }>;
        }
      }
    });
  }

  async function exchange<Value>(
    command: PaintRuntimeCommand, sequence: number, select: (event: PaintConnectionEvent) => Value | undefined
  ) {
    const result = new Promise<Value>((resolve, reject) => {
      eventListener = (event) => {
        try {
          const value = select(event);
          if (value !== undefined) {
            resolve(value);
          } else if (event.type === 'error' && !event.background) {
            reject(new Error(event.message));
          }
        } catch (error) {
          reject(error);
        }
      };
    });
    try {
      send(command, sequence);
      return await wait(result, command.type);
    } finally {
      eventListener = undefined;
    }
  }

  /** Only the watchdog and asynchronous GPU/I/O use host time. Zero-delay runtime yields keep their tape time. */
  async function wait<Value>(promise: Promise<Value>, label: string): Promise<Value> {
    const expiresAt = performance.now() + 15_000;
    const pending = Symbol();
    for (;;) {
      if (mismatch) {
        throw mismatch;
      }
      await timeline.advanceTo(timeline.atUs);
      const result = await Promise.race([
        promise,
        new Promise<typeof pending>((resolve) => setTimeout(resolve, 0, pending))
      ]);
      if (result !== pending) {
        return result as Value;
      }
      if (performance.now() >= expiresAt) {
        throw new Error(`Paint intent replay timed out at ${label}.`);
      }
    }
  }
}

function makeFence() {
  return { arrived: deferred(), permit: deferred(), complete: deferred() };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((finish) => { resolve = finish; });
  return { promise, resolve };
}

function makeIdleTimer() {
  let resolve!: (run: () => void) => void;
  const promise = new Promise<() => void>((finish) => { resolve = finish; });
  return { promise, resolve };
}

function replayStorage(store: PaintStorage, baseline: Blob, restored: boolean, history: DocumentHistory | undefined): PaintStorage {
  let fail = false;
  return {
    ...store,
    async load() {
      if (restored) {
        const drawing = await readPaintFile(baseline, async (tile) => store.capture(tile));
        const handoff: EngineHandoff | undefined = history && { version: 1, history };
        return { ...drawing, handoff };
      }
    },
    injectCheckpointFailure() { fail = true; },
    async save(...args) {
      if (fail) {
        fail = false;
        throw new Error('Injected Paint checkpoint failure.');
      }
      return store.save(...args);
    }
  };
}

import { errorMessage } from '@app-game/solid-gpu/errors';
import { createMemoryStorage } from '../composition/memoryStorage';
import type { PaintModules, PaintStorage } from '../composition/contracts';
import type { DebugProbe, DebugProbeReply, LayerTileHashes, PixelReadout, PixelRect } from '../debugProtocol';
import type { DocumentHistory } from '../document';
import { canonicalJson } from '../documentFeatures';
import { readPaintFile } from '../paintFile';
import { canRecordOperation } from '../operations/documentOperations';
import { createPaintRuntime } from '../paintRuntime';
import { encodePaintInput, type PaintConnectionCommand, type PaintConnectionEvent, type PaintRuntimeCommand } from '../protocol';
import { validInput, validRecordedMutation } from '../protocol/validate';
import { toBase64, type EngineHandoff } from '../storage';
import type { RuntimeContext } from '../runtime/context';
import type { createSelectionService } from '../runtime/selectionService';
import type { createStrokeService } from '../runtime/strokeService';
import type { createViewportService } from '../runtime/viewportService';
import { recordedStrokePlan, type StrokeExecutionPlan } from '../runtime/strokeExecutionPlan';
import { encodeStrokePlan, isIntentProbe } from './capture';
import { createIntentClock } from './clock';
import { createIntentDecoder, createIntentEncoder, parseIntentTape, type IntentEntry, type PaintIntentTape } from './tape';
import type { Result } from '../asyncResult';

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
  signal: AbortSignal;
  engineVersion: PaintIntentTape['header']['engine'];
  /** Earlier engine-2 recordings allowed feature writes during contact. */
  featureInterruptsStroke?: true;
  baseline: {
    lastOpId?: number;
    revisions?: PaintIntentTape['header']['revisions'];
    camera: PaintIntentTape['header']['view']['camera'];
    controls?: {
      viewport: ReturnType<ReturnType<typeof createViewportService>['intentControls']>;
      selection: ReturnType<ReturnType<typeof createSelectionService>['intentControls']>;
      stroke: ReturnType<ReturnType<typeof createStrokeService>['intentControls']>;
    };
  };
  strokeInputs: (seq: number) => { seed?: number; lod?: number };
  verifyStroke: (seq: number, plan: StrokeExecutionPlan) => Promise<void>;
  allocateId: () => string;
  progress: (draw: boolean) => boolean;
  queuedView: (seq: number) => boolean;
  beforeDispatch: (seq: number) => Promise<void> | undefined;
  /** Reports a raw command failure even when no replay probe is listening for runtime events. */
  recordedMutationFailed: (seq: number, type: PaintRuntimeCommand['type'], cause: unknown) => void;
  afterDispatch: (seq: number) => void;
  idle: NonNullable<RuntimeContext['strokeIdle']>;
};

/** Replays in an isolated runtime using the host's renderer recipe and an in-memory drawing store. */
export async function replayPaintIntents(
  value: unknown,
  modules: PaintModules,
  canvas: Init['canvas'],
  options: { presented?: PixelRect; document?: boolean; signal?: AbortSignal } = {}
): Promise<PaintIntentReplay> {
  const deadline = AbortSignal.timeout(90_000);
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  signal.throwIfAborted();
  const tape = parseIntentTape(value);
  const { header, body } = tape;
  const decoder = createIntentDecoder(header.resources);
  const [bytes, history, tools, historySource, controls] = await waitForIntentWork(Promise.all([
    decoder.binary(header.baseline),
    decoder.decode(header.history) as Promise<DocumentHistory | undefined>,
    decoder.decode(header.tools) as Promise<Init['tools']>,
    decoder.decode(header.historySource) as Promise<Init['historySource']>,
    header.controls === undefined ? undefined
      : decoder.decode(header.controls) as Promise<IntentReplayHooks['baseline']['controls']>
  ]), signal);
  const baseline = new Blob([bytes], { type: 'application/x-paint' });
  const timeline = createIntentClock();
  const readInput = async (entry: Extract<IntentEntry, { kind: 'input' }>) => {
    const command = await decoder.decode(entry.message);
    if (validRecordedMutation(command)) {
      return { ...entry, message: command, legacy: true as const };
    }

    if (!validInput(command, (type) => modules.observers?.some(({ id }) => id === type) ?? false) ||
        command.type === 'init' || command.type === 'dispose' ||
        (command.type === 'operation' && !canRecordOperation(command.operation)) ||
        (command.type === 'debug-probe' && isIntentProbe(command.probe.kind))) {
      throw new Error(`Invalid Paint intent input ${entry.seq}.`);
    }

    // Keep the original queue fence for read-only probes without running another diagnostic readback.
    const message: PaintConnectionCommand = command.type === 'debug-probe' &&
      command.probe.kind !== 'settle' && command.probe.kind !== 'inject-fault'
      ? { type: 'receipts', hash: false }
      : command;
    return { ...entry, message, legacy: false as const };
  };
  // A malformed resource or command fails before the renderer or queue is created.
  const schedule = await waitForIntentWork(Promise.all(body.map((entry) => entry.kind === 'input' ? readInput(entry) : entry)), signal);
  const fences = new Map(body.flatMap((entry) => entry.kind === 'dispatch' ? [[entry.seq, makeFence()] as const] : []));
  const strokes = new Map<number, NonNullable<Extract<IntentEntry, { kind: 'input' }>['stroke']>>();
  for (const entry of schedule) {
    if (entry.kind === 'input' && entry.stroke) {
      if (header.engine === 1 || !fences.has(entry.seq) ||
          (entry.message.type !== 'begin' && entry.message.type !== 'replace-stroke')) {
        throw new Error(`Invalid Paint intent stroke plan at input ${entry.seq}.`);
      }
      strokes.set(entry.seq, entry.stroke);
    }
  }
  const planEncoder = createIntentEncoder();
  const ingress = header.ingress;
  const finalSeq = schedule.reduce((max, entry) => 'seq' in entry ? Math.max(max, entry.seq) : max, ingress.seq);
  let seq = finalSeq;
  let nextId = 0;
  let nextIdle = 0;
  let nextIdleElapsed = 0;
  let nextProgress = 0;
  const idleTimers = new Map<number, ReturnType<typeof makeIdleTimer>>();
  let mismatch: Error | undefined;
  let eventListener: ((event: PaintConnectionEvent) => void) | undefined;
  const memory = createMemoryStorage();
  const runtime = createPaintRuntime({ postEnvelope: ({ payload }) => receiveEvent(payload) }, () => {}, {
    ...modules,
    // Observer output is external to the drawing. Preserve command admission, without waiting for UI thumbnails.
    observers: modules.observers?.map(({ id }) => ({ id, open: () => ({ receive() {}, changed() {}, dispose() {} }) })),
    async storage(name) {
      return replayStorage(await memory(name), baseline, header.restored, history);
    }
  }, {
    clock: timeline.clock,
    intentReplay: {
      signal,
      engineVersion: header.engine,
      featureInterruptsStroke: header.featureInterruptsStroke,
      baseline: { camera: header.view.camera, controls, lastOpId: ingress.lastOpId, revisions: header.revisions },
      strokeInputs(seq) {
        const expected = strokes.get(seq);
        return { seed: expected?.seed, lod: expected?.brushLod };
      },
      async verifyStroke(seq, plan) {
        const expected = strokes.get(seq);
        try {
          const actual = await encodeStrokePlan(recordedStrokePlan(plan), planEncoder);
          if (!expected || canonicalJson(actual) !== canonicalJson(expected)) {
            throw new Error('the resolved execution differs from the recorded plan');
          }
          strokes.delete(seq);
        } catch (error) {
          mismatch ??= new Error(`Paint replay stroke plan drift at input ${seq}: ${String(error)}.`, { cause: error });
          throw mismatch;
        }
      },
      progress(draw) {
        if (!header.progress) {
          return draw;
        }
        const decision = header.progress[nextProgress++];
        if (decision === undefined) {
          mismatch ??= new Error('Paint replay made an unexpected stroke progress decision.');
          throw mismatch;
        }
        return decision;
      },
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
      afterDispatch(seq) {
        if (strokes.has(seq)) {
          mismatch ??= new Error(`Paint replay stroke plan drift at input ${seq}: the renderer did not compile the plan.`);
        }
        fences.get(seq)?.complete.resolve();
      },
      recordedMutationFailed(seq, type, cause) {
        mismatch ??= new Error(`Paint replay could not reproduce raw ${type} at input ${seq}: ${errorMessage(cause)}`, { cause });
      }
    }
  });

  try {
    await exchange({
      type: 'init', canvas, size: header.view.size, dpr: header.view.dpr,
      debugBridge: true, tools, historySource, storageName: `intent-replay-${crypto.randomUUID()}`
    }, ingress.seq, (event) => event.type === 'ready' ? true : undefined);

    let inputs = 0;
    for (const entry of schedule) {
      signal.throwIfAborted();
      await timeline.advanceTo(entry.atUs);
      switch (entry.kind) {
        case 'input':
          if (entry.legacy) {
            runtime.receiveRecordedMutation(entry.message, ingress.generation, entry.seq);
          } else {
            send(entry.message, entry.seq);
          }
          inputs++;
          break;
        case 'dispatch': {
          const fence = fences.get(entry.seq)!;
          await wait(fence.arrived.promise);
          fence.permit.resolve();
          break;
        }
        case 'complete':
          await wait(fences.get(entry.seq)!.complete.promise);
          break;
        case 'stroke-idle': {
          const timer = idleTimers.get(entry.timer) ?? makeIdleTimer();
          idleTimers.set(entry.timer, timer);
          const run = await wait(timer.promise);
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
    if (header.progress && nextProgress !== header.progress.length) {
      throw new Error('Paint replay did not consume all recorded stroke progress decisions.');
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
      ...(document && { document: toBase64(new Uint8Array(await waitForIntentWork(document.arrayBuffer(), signal))) })
    };
  } finally {
    for (const fence of fences.values()) {
      fence.permit.resolve();
    }
    mismatch = undefined;
    const shutdown = runtime.terminate();
    if (!signal.aborted) {
      await wait(shutdown);
    }
  }

  function send(command: PaintConnectionCommand, sequence: number) {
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
    command: PaintConnectionCommand, sequence: number, select: (event: PaintConnectionEvent) => Value | undefined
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
      return await wait(result);
    } finally {
      eventListener = undefined;
    }
  }

  /** Zero-delay runtime yields keep their tape time while GPU and I/O complete on host time. */
  async function wait<Value>(promise: Promise<Value>): Promise<Value> {
    let result: Result<Value, unknown> | undefined;
    void promise.then(
      (value) => { result = { ok: true, value }; },
      (error: unknown) => { result = { ok: false, error }; }
    );
    while (!result) {
      signal.throwIfAborted();
      if (mismatch) {
        throw mismatch;
      }
      await timeline.advanceTo(timeline.atUs);
      if (!result) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
    if (mismatch) {
      throw mismatch;
    }
    if (!result.ok) {
      throw result.error;
    }
    return result.value;
  }
}

/** Shares replay's cancellation and deadline with async work, including runtime debug reads. */
export async function waitForIntentWork<Value>(work: Value | PromiseLike<Value>, signal: AbortSignal): Promise<Value> {
  let cancel: (() => void) | undefined;
  try {
    const aborted = new Promise<never>((_resolve, reject) => {
      cancel = () => reject(signal.reason);
      if (signal.aborted) {
        cancel();
      } else {
        signal.addEventListener('abort', cancel, { once: true });
      }
    });
    return await Promise.race([aborted, work]);
  } finally {
    if (cancel) {
      signal.removeEventListener('abort', cancel);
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

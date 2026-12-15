import type { Camera, ViewSize } from '@app-game/paint-core/camera';
import type {
  ComposedReadout,
  DebugProbe,
  DebugProbePhase,
  DebugProbeReply,
  LayerTileHashes,
  PaintDebugFault,
  PixelProvenance,
  PixelReadout,
  PixelRect
} from '@app-game/paint-core/debugProtocol';
import type { EditReceipt, StateEvent, TelemetryEvent } from '@app-game/paint-core/protocol';
import type { PaintIntentTape } from '@app-game/paint-core/intentLog';
import type { PaintIntentReplay } from '@app-game/paint-core/intentLog/replay';
import { toBase64 } from '@app-game/paint-core/storage';
import type { MonitorReport } from '@app-game/solid-gpu/performance/makePerformanceReports';
import type { Result } from 'neverthrow';
import { documentOperations } from '@app-game/paint-core/operations/document';
import { createContext, createEffect, getOwner, onCleanup, runWithOwner, untrack } from 'solid-js';
import { z } from 'zod';
import { maxArtifactBytes } from '../../../scripts/paint-devtools/limits.mjs';
import { isBrushSlot } from '../../shared/paintTools';
import type { PaintError } from '../../shared/errors';
import type { PaintTool } from '../brush';
import type { ExecutionMode, PaintEngine } from '../engine';
import type { DispatchResult, OperatorDescriptor, OperatorDispatcher } from '../operators';
import {
  concretePropertyAddressSchema, path, type ConcretePropertyAddress, type createPaintProperties, type PaintPropertyFilter,
  type PropertyIdentity
} from '../properties';
import { makeStrokeMonitor } from '../performance';
import type { InputRecording, RecordedPointer } from '../recording';
import { dispatchPenStroke, dispatchRecording } from './dispatchRecording';
import type { createPaintTrace, PaintTrace, PaintTraceError } from './paintTrace';

/** Cloneable settlement shared by operator dispatch and debug property writes. */
export type PaintDebugDispatchResult = DispatchResult & Partial<PropertyIdentity>;

/** Developer and test access to the editor's primary drawing session. */
export type PaintDebugApi = {
  /** Returns a synchronous snapshot of editor state. */
  getState(): PaintDebugState;
  /** Enables telemetry for this debug session. Returns the latest event, or undefined before the first sample. */
  getTelemetry(): TelemetryEvent | undefined;
  /**
   * Returns the latest presented frame's render graph. The viewport builds graphs only while one is wanted, so the
   * first call arms them for {@link renderGraphArmMs} (each call renews it) and may answer `{ pending: true }`
   * before a frame has presented; call again for the data.
   */
  getRenderGraph(): Promise<NonNullable<TelemetryEvent['renderGraph']> | { pending: true }>;
  /** Waits for rendering, observers and, by default, the IndexedDB drawing and camera writes. Defaults to 30 seconds. */
  waitSettled(options?: { persisted?: boolean; timeoutMs?: number }): Promise<PaintDebugState>;
  /** Hashes committed pixels and ordered layer metadata. Layer positions stand in for session-specific IDs. */
  getDocumentHash(): Promise<string>;
  /** Hashes committed tiles keyed by raster layer or mask ID, then by tile key. Omits implicit tiles. */
  getLayerTileHashes(): Promise<LayerTileHashes>;
  /** Reads the primary canvas in device pixels, including paper and GPU overlays. Defaults to the whole frame. */
  readPresentedPixels(rect?: PixelRect): Promise<PixelReadout>;
  /**
   * Reads the composed image in backing pixels (canvas size times the render scale, which `frame` reports): the
   * document's premultiplied 8-bit RGBA after compositing, before paper, overlays and the swapchain. Defaults to all.
   */
  readComposedPixels(rect?: PixelRect): Promise<ComposedReadout>;
  /** Reads premultiplied RGBA or stored mask coverage at document coordinates. Empty bounds return a 0×0 readout. */
  readLayerPixels(layerId: string, rect?: PixelRect, options?: { target?: 'pixels' | 'mask' }): Promise<PixelReadout>;
  /**
   * Explains document pixel (x, y): what every layer and folder stores there, what each adds, the running composite and
   * the final committed color (`finalRgba`: premultiplied encoded sRGB, without paper), plus a JSON repro bundle.
   */
  inspectPixel(point: { x: number; y: number }): Promise<PixelProvenance>;
  /** Returns recent commands, events and errors in bounded logs. */
  getTrace(): PaintTrace;
  /** Returns the most recent published receipt, if one has arrived since clearing the trace. */
  getLastReceipt(): EditReceipt | undefined;
  /** Clears the recorded traffic and errors. */
  clearTrace(): void;
  /** Defaults to pen. Resolves after the editor posts `end` and rejects if input takes a non-drawing path. */
  synthStroke(stroke: PaintDebugStroke): Promise<void>;
  /** Replays input against the current drawing and returns the number of engine commands it posted. */
  replayRecording(recording: InputRecording): Promise<number>;
  /** Paints a single timed pen contact on the current canvas and measures its frames while DevTools is attached. */
  replayPenStroke(events: RecordedPointer[], placement: 'center' | 'original'): Promise<{
    commands: number;
    receipt: EditReceipt;
    timing: MonitorReport;
    errors: PaintTraceError[];
    warnings: PaintTraceError[];
  }>;
  /** Seals the current drawing and starts recording input. Include existing undo/redo history only when requested. */
  startIntents(options?: { history?: boolean; seed?: number }): Promise<void>;
  /** Ends recording at the current queue boundary and retains the tape for export. */
  stopIntents(): Promise<void>;
  /** Stops recording if active and exports its portable baseline and input. */
  exportIntents(): Promise<PaintIntentTape>;
  /** Replays in isolation. Apply replaces the open drawing and autosave persists it. Defaults to false. */
  replayIntents(tape: unknown, options?: { presented?: PixelRect; apply?: boolean }): Promise<PaintIntentReplay>;
  /** Fails the next persisted settlement's checkpoint, or triggers a native GPU fault and waits for its report. */
  injectFault(fault: PaintDebugFault): Promise<void>;
  /** Returns the editor's portable .paint file as base64. */
  exportPaintFile(): Promise<string>;
  /** Takes a settled .paint snapshot with the hash of its committed document. */
  exportPaintFileWithHash(): Promise<{ data: string; documentHash: string }>;
  /** Imports a base64 .paint file, then waits for the replacement drawing to settle. */
  loadPaintFile(base64: string): Promise<void>;
  /** The execution mode of the current connection. */
  executionMode(): ExecutionMode;
  /** Lists all registered operators (session and host-extended) with live enabled flags. */
  listOperators(): OperatorDescriptor[];
  /**
   * Lists live session properties and keyed templates by default. Request concrete keys for device properties
   * such as `pen.pressureCurve`, or use a layer ID to list a layer's live values. Invalid filters throw ZodError.
   */
  listProperties(filter?: PaintPropertyFilter): ReturnType<ReturnType<typeof createPaintProperties>['describe']>;
  /**
   * Dispatches the setter of a structured address or a legacy key. The reply includes the property identity when known.
   * Opacity writes return the engine settlement, including for unchanged values and deleted layers.
   */
  setProperty(address: ConcretePropertyAddress | string, value: unknown): Promise<PaintDebugDispatchResult>;
  /** Dispatches an operator by id with optional params and resolves to its cloneable outcome. */
  dispatch(id: string, params?: unknown): Promise<DispatchResult>;
};

/** Cloneable editor state, including the most recent runtime queue observations. */
export type PaintDebugState = {
  revision: number;
  layers: {
    id: string;
    name: string;
    kind: 'raster' | 'group';
    visible: boolean;
    opacity: number;
    blend: StateEvent['document']['nodes'][number]['blend'];
    hasMask: boolean;
    maskId?: string;
  }[];
  activeId: string;
  activeTarget: 'layer' | 'mask';
  activePaintable: boolean;
  /** Whether the current engine holds copied pixels. */
  hasClipboard: boolean;
  /** Whether the document composites layers in linear light. */
  linearBlending: boolean;
  canUndo: boolean;
  canRedo: boolean;
  tool: PaintTool;
  brush: { id: string; name?: string; size: number; opacity?: number; color: string };
  camera: Camera;
  /** Primary canvas size in CSS pixels. */
  canvas: ViewSize;
  /**
   * Presented frame size in device pixels. Whole-frame reads use it as a budget hint.
   * This is the canvas element's bitmap size: the renderer's backing size in main-thread
   * mode, after the renderer has resized that canvas. In worker mode the element is the
   * placeholder left by `transferControlToOffscreen`, so the value is only an estimate.
   * `readDebugPresented` enforces the byte budget on the renderer's real frame size
   * before it allocates the readback.
   */
  presented: ViewSize;
  saveState: StateEvent['saveState'];
  ready: boolean;
  switching: boolean;
  executionMode: ExecutionMode;
  queue: {
    outstandingRequests: number;
    /** Successful posts since the last acknowledged settlement fence. Some may already be applied. */
    commandsSinceProbe: number;
    drawing: boolean;
    pendingSaves: number;
    runtimePhase?: DebugProbePhase;
  };
  recentErrors: PaintTraceError[];
  error?: { kind: PaintError['kind']; code?: string; message: string };
};

/** Pointer samples in CSS pixels, relative to the canvas by default. Time is the event timestamp in milliseconds. */
export type PaintDebugStroke = {
  points: { x: number; y: number; pressure: number; tiltX?: number; tiltY?: number; time: number }[];
  pointerType?: 'pen' | 'mouse' | 'touch';
  coordinates?: 'canvas' | 'viewport';
};

declare global {
  interface Window {
    __paintDebug?: PaintDebugApi;
  }
}

/** How long one `getRenderGraph` call keeps the viewport building render graph snapshots. */
export const renderGraphArmMs = 10_000;

/** Opts the standalone editor tree in to the bridge. Its primary LEGO session consumes this. */
export const PaintDebugHost = createContext(false);

/** Installs the bridge for the explicitly selected editor owner and cleans it up at disposal. */
export function installPaintDebug(
  trace: ReturnType<typeof createPaintTrace>,
  session: {
    engine: PaintEngine;
    canvas: () => HTMLCanvasElement | undefined;
    camera: () => Camera;
    size: () => ViewSize;
    tool: () => PaintTool;
    brush: () => PaintDebugState['brush'];
    error: () => PaintError | undefined;
    hasClipboard?: () => boolean;
    operators: Pick<OperatorDispatcher<never>, 'list' | 'dispatch'>;
    /** Session registry used for property descriptors and brush opacity in snapshots. */
    properties?: Pick<ReturnType<typeof createPaintProperties>, 'describe' | 'bind' | 'prepareWireWrite'>;
  }
) {
  const { engine, properties } = session;
  const debug = engine.debug;
  if (!debug) {
    throw new Error('Paint debug needs an observed editor connection.');
  }

  const { pendingRequests, probe: sendProbe, armRenderGraph: sendRenderGraphArmed } = debug;
  const lifetime = new AbortController();
  const owner = getOwner();
  let releaseTelemetry: (() => void) | undefined;
  /** Telemetry subscription held only while render graphs are armed, so one graph read does not keep profiling on. */
  let releaseGraphTelemetry: (() => void) | undefined;
  let disarmRenderGraph: ReturnType<typeof setTimeout> | undefined;
  const api: PaintDebugApi = {
    getState,
    getTelemetry,
    async getRenderGraph() {
      if (armRenderGraph() || !trace.telemetry()?.renderGraph) {
        await waitSettled({ persisted: false });
      }

      const graph = trace.telemetry()?.renderGraph;
      return graph ? structuredClone(graph) : { pending: true };
    },
    waitSettled,
    async getDocumentHash() {
      return (await probe({ kind: 'document-hash' })).hash;
    },
    async getLayerTileHashes() {
      return (await probe({ kind: 'layer-tile-hashes' })).hashes;
    },
    async readPresentedPixels(rect) {
      return (await probe({ kind: 'presented-pixels', rect })).pixels;
    },
    async readComposedPixels(rect) {
      return (await probe({ kind: 'composed-pixels', rect })).pixels;
    },
    async readLayerPixels(layerId, rect, options) {
      return (await probe({ kind: 'layer-pixels', layerId, rect, target: options?.target ?? 'pixels' })).pixels;
    },
    async inspectPixel({ x, y }) {
      return (await probe({ kind: 'inspect-pixel', x, y })).provenance;
    },
    getTrace: () => trace.read(debug.receipts()),
    getLastReceipt: () => structuredClone(debug.receipts().at(-1)),
    clearTrace() {
      trace.clear();
      debug.clearReceipts();
    },
    async synthStroke(stroke) {
      const canvas = untrack(session.canvas);
      if (!canvas || !untrack(engine.canEdit) || engine.isDrawing()) {
        throw new Error('The drawing canvas is busy or unavailable.');
      }

      const ending = trace.endCount();
      dispatchStroke(canvas, stroke);
      if (trace.endCount() === ending) {
        throw new Error('The canvas did not post a stroke end. Check the active tool, layer and pointer type.');
      }
    },
    async replayRecording(recording) {
      await waitSettled();
      const canvas = untrack(session.canvas);
      if (!canvas) {
        throw new Error('The drawing canvas is unavailable.');
      }

      const start = trace.watermark();
      await dispatchRecording(canvas, recording, lifetime.signal);
      await waitSettled();
      return trace.watermark() - start;
    },
    async replayPenStroke(events, placement) {
      const state = await waitSettled();
      const canvas = untrack(session.canvas);
      if (!canvas || !state.activePaintable || !isBrushSlot(state.tool)) {
        throw new Error('Select a brush or eraser and a paintable layer before replaying a pen stroke.');
      }

      const start = trace.watermark();
      const ending = trace.endCount();
      const last = api.getLastReceipt()?.opId;
      const monitor = makeStrokeMonitor(state.executionMode, state.canvas);
      // The bridge requests engine frames for the lifetime of this call, even with the performance overlay closed.
      const unsubscribe = engine.events.on('frame', monitor.record);
      const startedAt = performance.now();
      try {
        await dispatchPenStroke(canvas, events, lifetime.signal, placement);
        await waitSettled({ persisted: false });
      } finally {
        unsubscribe();
      }

      const receipt = api.getLastReceipt();
      if (trace.endCount() !== ending + 1 || receipt?.kind !== 'stroke' || receipt.opId === last ||
          receipt.status !== 'committed' || canvas !== untrack(session.canvas)) {
        throw new Error('Expected exactly one committed pen stroke. Inspect paint_trace and the active tool.');
      }

      const { errors, warnings } = trace.read();
      const duringStroke = (entry: PaintTraceError) => entry.lastTime >= startedAt;
      return {
        commands: trace.watermark() - start, receipt, timing: monitor.report(),
        errors: errors.filter(duringStroke), warnings: warnings.filter(duringStroke)
      };
    },
    async startIntents({ history, seed } = {}) {
      await waitSettled({ persisted: false });
      await probe({ kind: 'start-intents', history, seed });
    },
    async stopIntents() {
      await probe({ kind: 'stop-intents' });
    },
    async exportIntents() {
      return (await probe({ kind: 'export-intents' })).tape;
    },
    async replayIntents(tape, { presented, apply = false } = {}) {
      const { replay } = await probe({ kind: 'replay-intents', tape, presented, document: apply });
      if (apply && replay.document) {
        await api.loadPaintFile(replay.document);
      }
      const { document: _portable, ...result } = replay;
      return result;
    },
    async injectFault(fault) {
      await probe({ kind: 'inject-fault', fault });
    },
    async exportPaintFile() {
      const file = unwrap(await engine.exportFile('document'));
      return toBase64(new Uint8Array(await file.arrayBuffer()));
    },
    async exportPaintFileWithHash() {
      await waitSettled({ persisted: false });
      const connection = untrack(engine.session);
      const revision = untrack(() => engine.state().revision);
      const documentHash = await api.getDocumentHash();
      const file = unwrap(await engine.exportFile('document'));
      if (file.size > maxArtifactBytes) {
        throw new Error(`The .paint file exceeds the ${maxArtifactBytes}-byte DevTools bridge limit.`);
      }

      const after = await api.getDocumentHash();
      if (documentHash !== after || revision !== untrack(() => engine.state().revision) || connection !== untrack(engine.session)) {
        throw new Error('The drawing changed during export. Retry after the editor settles.');
      }

      return { data: toBase64(new Uint8Array(await file.arrayBuffer())), documentHash };
    },
    async loadPaintFile(base64) {
      const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
      const outcome = await api.dispatch(documentOperations.import.id, { file: new Blob([bytes]) });
      if (outcome.status !== 'committed') {
        throw new Error(outcome.reason);
      }

      await waitSettled();
    },
    executionMode: () => untrack(engine.mode),
    listOperators: () => structuredClone(untrack(() => session.operators.list())),
    listProperties(filter) {
      const parsed = propertyFilterSchema.parse(filter);
      return structuredClone(untrack(() => propertyRegistry().describe(parsed)));
    },
    async setProperty(address, value) {
      const parsed = propertyTargetSchema.safeParse(address);
      if (!parsed.success) {
        return { status: 'refused', code: 'invalid-params', reason: 'Invalid property address.', requestId: crypto.randomUUID() };
      }

      const { intent, property } = untrack(() => propertyRegistry().prepareWireWrite(parsed.data, value));
      const settlement = intent.status === 'dispatch'
        ? await api.dispatch(intent.id, intent.params)
        : { ...intent, requestId: crypto.randomUUID() };
      return { ...settlement, ...property };
    },
    async dispatch(id, params) {
      const outcome = await untrack(() => session.operators.dispatch(id, params, { source: 'debug' }));
      const { value, ...settlement } = outcome;
      const clone = cloneIfPossible(value);
      return clone === undefined ? settlement : { ...settlement, value: clone };
    }
  };
  window.__paintDebug = api;
  createEffect(() => [engine.ready(), engine.switching(), engine.session()], trace.notify);
  onCleanup(() => {
    releaseTelemetry?.();
    releaseGraphTelemetry?.();
    clearTimeout(disarmRenderGraph);
    lifetime.abort(new Error('The Paint debug session was disposed.'));
    if (window.__paintDebug === api) {
      delete window.__paintDebug;
    }
  });

  function propertyRegistry() {
    if (!properties) {
      throw new Error('The Paint property registry is not installed.');
    }

    return properties;
  }

  function enableTelemetry() {
    lifetime.signal.throwIfAborted();
    releaseTelemetry ??= runWithOwner(owner, engine.subscribeTelemetry);
  }

  /**
   * Asks the viewport for render graphs, and holds a telemetry subscription for them, for the next
   * {@link renderGraphArmMs}; true when none were wanted before.
   */
  function armRenderGraph() {
    lifetime.signal.throwIfAborted();
    const fresh = disarmRenderGraph === undefined;
    clearTimeout(disarmRenderGraph);
    releaseGraphTelemetry ??= runWithOwner(owner, engine.subscribeTelemetry);
    disarmRenderGraph = setTimeout(() => {
      disarmRenderGraph = undefined;
      releaseGraphTelemetry?.();
      releaseGraphTelemetry = undefined;
      sendRenderGraphArmed(false);
    }, renderGraphArmMs);
    // Sent every time: a replaced engine starts disarmed while the timer is still running.
    sendRenderGraphArmed(true);
    return fresh;
  }

  function getTelemetry() {
    enableTelemetry();
    return structuredClone(trace.telemetry());
  }

  function getState(): PaintDebugState {
    return untrack(() => {
      const document = engine.state();
      const error = session.error();
      const surface = session.canvas();
      const brush = session.brush();
      const opacity = properties?.bind(path.brush.opacity).read();
      return {
        revision: document.revision,
        layers: document.nodes.map(({ id, name, kind, visible, opacity, blend, mask }) => ({
          id, name, kind, visible, opacity, blend, hasMask: !!mask, maskId: mask?.id
        })),
        activeId: document.activeId,
        activeTarget: document.activeTarget.type === 'mask' ? 'mask' : 'layer',
        activePaintable: document.activePaintable,
        hasClipboard: session.hasClipboard?.() ?? false,
        linearBlending: document.linearBlending,
        canUndo: document.canUndo,
        canRedo: document.canRedo,
        tool: session.tool(),
        brush: opacity === undefined ? brush : { ...brush, opacity },
        camera: { ...session.camera() },
        canvas: { ...session.size() },
        presented: { width: surface?.width ?? 0, height: surface?.height ?? 0 },
        saveState: engine.saveState(),
        ready: engine.ready(),
        switching: engine.switching(),
        executionMode: engine.mode(),
        queue: {
          outstandingRequests: pendingRequests(),
          commandsSinceProbe: trace.unacknowledged(),
          drawing: engine.isDrawing(),
          pendingSaves: trace.pendingSaves(),
          runtimePhase: trace.phase()
        },
        recentErrors: trace.recentErrors(),
        ...(error && { error: { kind: error.kind, code: 'code' in error ? error.code : undefined, message: error.message } })
      };
    });
  }

  async function waitSettled({ persisted = true, timeoutMs = 30_000 } = {}) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2 ** 31 - 1) {
      throw new Error('timeoutMs must be positive and at most 2,147,483,647.');
    }

    let stage = 'editor readiness';
    const deadline = new AbortController();
    const signal = AbortSignal.any([lifetime.signal, deadline.signal]);
    const timer = setTimeout(() => {
      const state = getState();
      deadline.abort(new Error(
        `Paint did not settle within ${timeoutMs} ms waiting for ${state.queue.runtimePhase ?? stage} ` +
        `(ready=${state.ready}, switching=${state.switching}, requests=${state.queue.outstandingRequests}, ` +
        `commandsSinceProbe=${state.queue.commandsSinceProbe}, drawing=${state.queue.drawing}, ` +
        `saveState=${state.saveState}, pendingSaves=${state.queue.pendingSaves}` +
        `${state.error ? `, lastError=${state.error.message}` : ''}).`
      ));
    }, timeoutMs);
    try {
      signal.throwIfAborted();
      const aborted = new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      return await Promise.race([settle(), aborted]);
    } finally {
      clearTimeout(timer);
      deadline.abort();
    }

    async function settle(): Promise<PaintDebugState> {
      while (true) {
        signal.throwIfAborted();
        if (!uiIdle()) {
          stage = 'editor readiness, input or engine requests';
          await trace.change(signal);
          continue;
        }

        const connection = untrack(engine.session);
        const through = trace.watermark();
        stage = 'runtime command queue';
        let reply: Extract<DebugProbeReply, { kind: 'settle' }>;
        try {
          reply = await probe({ kind: 'settle', persisted }, signal);
        } catch (error) {
          signal.throwIfAborted();
          if (connection !== untrack(engine.session) || !untrack(engine.canEdit)) {
            continue;
          }

          throw error;
        }

        signal.throwIfAborted();
        trace.acknowledged(through);
        stage = 'the next editor animation frame';
        await nextFrame(signal);
        if (through !== trace.watermark() || !uiIdle()) {
          continue;
        }

        if (reply.drawing) {
          stage = 'the runtime stroke to end';
          await trace.change(signal);
          continue;
        }

        const state = getState();
        if (persisted && (reply.pendingSaves || state.saveState !== 'saved')) {
          throw new Error(`The Paint checkpoint is ${state.saveState}, with ${reply.pendingSaves} saves pending.`);
        }

        return state;
      }
    }
  }

  function uiIdle() {
    return untrack(engine.canEdit) && !engine.isDrawing() && pendingRequests() === 0;
  }

  async function probe<Kind extends DebugProbe['kind']>(
    request: Extract<DebugProbe, { kind: Kind }>,
    signal = lifetime.signal
  ) {
    signal.throwIfAborted();
    try {
      const result = await sendProbe(request, signal);
      signal.throwIfAborted();
      const reply = unwrap(result);
      if (!matches(reply, request.kind)) {
        throw new Error(`Paint returned "${reply.kind}" for a "${request.kind}" probe.`);
      }

      return reply;
    } finally {
      trace.notify();
    }
  }
}

function matches<Kind extends DebugProbeReply['kind']>(
  reply: DebugProbeReply,
  kind: Kind
): reply is Extract<DebugProbeReply, { kind: Kind }> {
  return reply.kind === kind;
}

const propertyTargetSchema = z.union([z.string(), concretePropertyAddressSchema]);

/** The filter of `listProperties`, as the devtools tool takes it: no unknown keys, no empty keys or layer IDs. */
const propertyFilterSchema = z
  .strictObject({
    keys: z.array(z.string().min(1)).optional(),
    layerId: z.string().min(1).optional()
  })
  .optional() satisfies z.ZodType<PaintPropertyFilter | undefined>;

function unwrap<Value>(result: Result<Value, PaintError>): Value {
  if (result.isErr()) {
    throw new Error(result.error.message, { cause: result.error });
  }

  return result.value;
}

/** Clones `value` when structuredClone accepts it, returning `undefined` for non-cloneable values. */
function cloneIfPossible(value: unknown): unknown {
  if (value === undefined) {
    return undefined;
  }

  try {
    return structuredClone(value);
  } catch {
    return undefined;
  }
}

function nextFrame(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const frame = requestAnimationFrame(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    });
    const cancel = () => cancelAnimationFrame(frame);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

/** Sends the same events as native input. The editor decides whether a pointer paints, navigates, or uses a tool. */
function dispatchStroke(canvas: HTMLCanvasElement, { points, pointerType = 'pen', coordinates = 'canvas' }: PaintDebugStroke) {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || points.some((point, index) =>
    ![point.x, point.y, point.time, point.pressure, point.tiltX ?? 0, point.tiltY ?? 0].every(Number.isFinite) ||
    point.pressure < 0 || point.pressure > 1 || (index > 0 && point.time < points[index - 1]!.time)
  )) {
    throw new Error('A stroke needs finite points in time order, with pressure between zero and one.');
  }

  const { left, top } = coordinates === 'canvas' ? canvas.getBoundingClientRect() : { left: 0, top: 0 };
  dispatch('pointerdown', first);
  for (const point of points.slice(1)) {
    dispatch('pointermove', point);
  }

  dispatch('pointerup', last);

  function dispatch(type: 'pointerdown' | 'pointermove' | 'pointerup', point: PaintDebugStroke['points'][number]) {
    const event = new PointerEvent(type, {
      pointerId: 2_147_483_647,
      pointerType,
      isPrimary: true,
      bubbles: true,
      composed: true,
      cancelable: true,
      clientX: left + point.x,
      clientY: top + point.y,
      pressure: type === 'pointerup' ? 0 : point.pressure,
      tiltX: point.tiltX,
      tiltY: point.tiltY,
      button: type === 'pointermove' ? -1 : 0,
      buttons: type === 'pointerup' ? 0 : 1
    });
    Object.defineProperty(event, 'timeStamp', { value: point.time });
    canvas.dispatchEvent(event);
  }
}

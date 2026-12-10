import {
  decodePaintOutput, encodePaintInput, type PaintConnectionCommand, type PaintConnectionEvent, type PaintOutputEnvelope
} from '@app-game/paint-core/protocol';
import { openWorker, type WorkerFactory } from '@app-game/solid-gpu/worker/openWorker';
import type { WorkerFailure } from '@app-game/solid-gpu/worker/workerProtocol';
import { err, ok, type Result } from 'neverthrow';
import { engineError, type EngineError } from '../../shared/errors';
import { openLocalEngine } from './openLocalEngine';
import { createSharedPaintSamples, type PaintWorkerInput } from './sharedPaintSamples';
import PaintWorker from './paint.worker?worker';
import { notifyPaintCanvas } from '../../shared/paintCanvasUpdates';

/**
 * Opens a drawing engine for one canvas and posts its `init` command. In `worker` mode the canvas is transferred to an
 * OffscreenCanvas owned by a module worker; in `main` mode the same engine runs on this thread with the DOM canvas.
 * The caller must `close()` the transport. Fails when the browser lacks the required APIs or the worker cannot start.
 */
export function openPaintTransport(
  mode: ExecutionMode,
  canvas: HTMLCanvasElement,
  init: EngineInit,
  handlers: EngineHandlers
): Result<PaintTransport, EngineError> {
  if (!navigator.gpu) {
    return err(engineError('unsupported', noWebGpuMessage));
  }

  const wire = createPaintWireClient((event) => {
    handlers.message(event);
    if (mode === 'worker' && event.type === 'state') {
      notifyPaintCanvas(canvas);
    }
  });
  if (mode === 'main') {
    return ok(openLocalEngine(canvas, init, handlers, wire));
  }

  if (!canvas.transferControlToOffscreen) {
    return err(engineError('unsupported', noOffscreenCanvasMessage));
  }

  return openPaintWorker(canvas, init, handlers.error, wire);
}

/** Where the drawing engine runs. Both modes execute the same recipe; `main` avoids Worker and OffscreenCanvas. */
export type ExecutionMode = 'worker' | 'main';

/** Commands accepted after `init`, which the transport posts itself with the mode-specific canvas. */
export type EngineCommand = Exclude<PaintConnectionCommand, { type: 'init' }>;

/** Serializable `init` options shared by both modes. */
export type EngineInit = Omit<Extract<PaintConnectionCommand, { type: 'init' }>, 'type' | 'canvas'>;

/** Receives engine events and native transport failures. Callbacks must not throw. */
export type EngineHandlers = {
  message: (event: PaintConnectionEvent) => void;
  error: (failure: WorkerFailure) => void;
};

/** An open engine connection. */
export type PaintTransport = {
  /** Identifies the runtime's v1 envelope and operation milestones. */
  generation: number;
  /** Posts one command after `init`, in order. Posting after `close()` is ignored. */
  post: (command: EngineCommand) => Result<void, EngineError>;
  /**
   * Stops the engine: a worker is asked to shut down and terminated after a short grace period; the main-thread
   * engine releases its resources. Send `dispose` first and wait for `disposed` when the document must be saved.
   */
  close: () => void;
};

/** Names browsers that ship WebGPU, since iPad users on an older iPadOS see only a blank canvas otherwise. */
const noWebGpuMessage =
  'Paint needs WebGPU: Safari 26 or later (iPadOS 26, macOS), or a current Chrome or Edge with hardware acceleration enabled.';

const noOffscreenCanvasMessage =
  'Worker mode needs OffscreenCanvas. Turn off the worker in the Developer settings or update the browser.';

/** Starts the Vite module worker and transfers the canvas; the worker protocol only accepts an OffscreenCanvas. */
function openPaintWorker(
  canvas: HTMLCanvasElement,
  init: EngineInit,
  error: EngineHandlers['error'],
  wire: PaintWireClient
): Result<PaintTransport, EngineError> {
  let ring: ReturnType<typeof createSharedPaintSamples>;
  let ringReady = false;
  const opened = openWorker(createPaintWorker, {
    message: ({ data }) => wire.receive(data, (event) => {
      if (event.payload.type === 'ready') {
        ringReady = 'sampleBufferAdopted' in event && event.sampleBufferAdopted === true;
        if (!ringReady) {
          ring = undefined;
        }
      }
    }),
    error
  });
  if (opened.isErr()) {
    return err(engineError('stopped', 'Could not start the drawing worker.', opened.error));
  }

  const worker = opened.value;
  let offscreen: OffscreenCanvas;
  try {
    offscreen = canvas.transferControlToOffscreen();
  } catch (cause) {
    worker.close();
    return err(engineError('stopped', 'Could not transfer the drawing canvas.', cause));
  }
  const startup = wire.encode({ type: 'init', canvas: offscreen, ...init });
  ring = createSharedPaintSamples();
  let started = ring && worker.post({ ...startup, sampleBuffer: ring.sampleBuffer }, [offscreen]);
  if (!started || started.isErr()) {
    // A synchronous serialization failure leaves the canvas transferable and the init sequence unused.
    ring = undefined;
    started = worker.post(startup, [offscreen]);
  }
  if (started.isErr()) {
    worker.close();
    return err(engineError('stopped', 'Could not start the drawing worker.', started.error));
  }

  return ok({
    generation: wire.generation,
    post(command) {
      if (command.type === 'brush-resources' && command.action === 'put') {
        const pixels = new Uint8Array(command.resource.pixels);
        return worker.post(wire.encode({ ...command, resource: { ...command.resource, pixels } }), [pixels.buffer])
          .mapErr((cause) => engineError('stopped', 'Could not send brush pixels.', cause));
      }

      const envelope = wire.encode(command);
      if (ringReady && ring && command.type === 'samples') {
        const range = ring.write(envelope, command);
        if (range) {
          const sent = worker.post(range);
          if (sent.isOk()) {
            return ok();
          }
          // Earlier descriptors are still readable. Fall back for this and future packets.
          ring = undefined;
        }
      }

      return worker
        .post(envelope)
        .mapErr((failure) => engineError('stopped', 'Could not send the command to the drawing worker.', failure));
    },
    close() {
      ring = undefined;
      worker.close();
    }
  });
}

/** The native module constructor carries no message types. Bind its Paint protocol here. */
const createPaintWorker: WorkerFactory<PaintWorkerInput, unknown> = () => new PaintWorker();

/** Selects v1 before a canvas is transferred and rejects stale or replayed events. */
export function createPaintWireClient(message: EngineHandlers['message']) {
  const generation = ++lastGeneration;
  let sent = 0;
  let received = 0;
  return {
    generation,
    encode: (command: PaintConnectionCommand) => encodePaintInput(command, generation, ++sent),
    /** Calls `onAccepted` before delivering the payload, so the worker can finish its transport handshake first. */
    receive(data: unknown, onAccepted?: (event: PaintOutputEnvelope) => void) {
      const event = decodePaintOutput(data);
      if (event?.generation === generation && event.seq > received) {
        received = event.seq;
        onAccepted?.(event);
        message(event.payload);
      }
    }
  };
}

export type PaintWireClient = ReturnType<typeof createPaintWireClient>;

let lastGeneration = 0;

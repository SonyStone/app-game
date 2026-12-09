import type { PaintInputEnvelope, PaintRuntimeCommand } from '@app-game/paint-core/protocol';
import { ok, Result } from 'neverthrow';
import { engineError } from '../../shared/errors';
import type { EngineCommand, EngineHandlers, EngineInit, PaintTransport, PaintWireClient } from './openPaintTransport';
import { notifyPaintCanvas } from '../../shared/paintCanvasUpdates';
import type { createStudioRuntime } from './studioRuntime';

/**
 * Runs the Studio engine on the main thread, drawing into the DOM canvas without a Worker or OffscreenCanvas. The
 * engine module loads on demand, so commands posted before it loads, including `init`, are queued in order. Messages
 * are cloned in both directions, as at a worker boundary, so UI and document state never alias.
 */
export function openLocalEngine(
  canvas: HTMLCanvasElement, init: EngineInit, handlers: EngineHandlers, wire?: PaintWireClient
): PaintTransport {
  let runtime: ReturnType<typeof createStudioRuntime> | undefined;
  let closed = false;
  const queued: (PaintRuntimeCommand | PaintInputEnvelope)[] = [];
  deliver({ type: 'init', canvas, ...structuredClone(init) });
  // `catch` also reports a runtime that throws while starting, not only a module that fails to load.
  void import('./studioRuntime').then(start).catch((cause: unknown) => {
    if (!closed) {
      handlers.error({ kind: 'create', cause });
    }
  });

  return {
    generation: wire?.generation,
    post(command: EngineCommand) {
      if (closed) {
        return ok();
      }

      return Result.fromThrowable(
        () => structuredClone(command),
        (cause) => engineError('stopped', 'Could not send the command to the drawing engine.', cause)
      )().map(deliver);
    },
    close
  };

  function start({ createStudioRuntime }: typeof import('./studioRuntime')) {
    if (closed) {
      return;
    }

    const started = createStudioRuntime(postEvent, close, notifyPresentedCanvas, wire && {
      postEnvelope(event) {
        if (!closed) {
          wire.receive(structuredClone(event));
        }
      }
    });
    runtime = started;
    for (const command of queued.splice(0)) {
      send(started, command);
    }
  }

  function postEvent(event: Parameters<EngineHandlers['message']>[0]) {
    if (!closed) {
      handlers.message(structuredClone(event));
    }
  }

  /** Publishes only this transport's canvas and keeps UI errors out of the engine's submit task. */
  function notifyPresentedCanvas(presented: HTMLCanvasElement | OffscreenCanvas) {
    if (closed || presented !== canvas) {
      return;
    }

    try {
      notifyPaintCanvas(canvas);
    } catch (error) {
      console.warn('Could not notify observers of the presented paint canvas.', error);
    }
  }

  function deliver(command: PaintRuntimeCommand) {
    const message = wire?.encode(command) ?? command;
    if (runtime) {
      send(runtime, message);
    } else {
      queued.push(message);
    }
  }

  function send(started: NonNullable<typeof runtime>, message: PaintRuntimeCommand | PaintInputEnvelope) {
    if ('version' in message) {
      started.receive(message);
    } else {
      started.send(message);
    }
  }

  /** Releases the runtime; also called by the runtime itself after a `dispose` command has saved the document. */
  function close() {
    if (closed) {
      return;
    }

    closed = true;
    queued.length = 0;
    runtime?.terminate();
  }
}

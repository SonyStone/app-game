import type { PaintConnectionEvent } from '@app-game/paint-core/protocol';
import { openPaintTransport, type EngineCommand, type EngineInit, type ExecutionMode } from '../../src/features/engine/openPaintTransport';

/** Starts the editor transport on a private canvas. Its ready event arrives after this call returns. */
export function openHarnessEngine(mode: ExecutionMode, init: EngineInit, receive: (event: PaintConnectionEvent) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(init.size.width * init.dpr);
  canvas.height = Math.round(init.size.height * init.dpr);
  const opened = openPaintTransport(mode, canvas, init, {
    message: receive,
    error({ kind, cause }) {
      const message = cause instanceof Error || cause instanceof ErrorEvent ? cause.message
        : cause instanceof Event ? cause.type
          : String(cause);
      receive({ type: 'error', message: `Paint transport ${kind}: ${message}`, recoverable: false });
    }
  });
  if (opened.isErr()) {
    throw new Error(opened.error.message, { cause: opened.error.cause });
  }

  const transport = opened.value;
  return {
    send(command: EngineCommand) {
      const result = transport.post(command);
      if (result.isErr()) {
        receive({ type: 'error', message: result.error.message, recoverable: false });
      }
    },
    close: transport.close
  };
}

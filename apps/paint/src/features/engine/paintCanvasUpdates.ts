import { createEventBus } from '@solid-primitives/event-bus';

/** Observes the status sent after each canvas render, including in-progress strokes. Other status updates may also notify. */
export function observePaintCanvas(canvas: HTMLCanvasElement, notify: () => void): () => void {
  let events = canvasStates.get(canvas);
  if (!events) {
    events = createEventBus<void>();
    canvasStates.set(canvas, events);
  }

  return events.listen(notify);
}

/** Delivers a transport's state notification to consumers of that one displayed canvas. */
export function notifyPaintCanvas(canvas: HTMLCanvasElement) {
  canvasStates.get(canvas)?.emit();
}

const canvasStates = new WeakMap<HTMLCanvasElement, ReturnType<typeof createEventBus<void>>>();

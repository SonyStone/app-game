/** Observes canvas updates synchronously. Each caller owns its unsubscribe. */
export function observePaintCanvas(canvas: HTMLCanvasElement, notify: (version: number) => void): () => void {
  let state = canvasStates.get(canvas);
  if (!state) {
    state = { version: 0, listeners: new Set() };
    canvasStates.set(canvas, state);
  }

  const { listeners } = state;
  listeners.add(notify);
  return () => listeners.delete(notify);
}

/** Version of the latest update since this canvas was first observed. */
export function paintCanvasVersion(canvas: HTMLCanvasElement) {
  return canvasStates.get(canvas)?.version ?? 0;
}

/** Notifies this canvas's listeners independently in the submit task on main, or on a worker status message. */
export function notifyPaintCanvas(canvas: HTMLCanvasElement) {
  const state = canvasStates.get(canvas);
  if (!state) {
    return;
  }

  const version = ++state.version;
  if (state.listeners.size === 0) {
    return;
  }

  for (const listener of [...state.listeners]) {
    try {
      listener(version);
    } catch (error) {
      console.warn('A paint canvas update listener failed.', error);
    }
  }
}

const canvasStates = new WeakMap<HTMLCanvasElement, { version: number; listeners: Set<(version: number) => void> }>();

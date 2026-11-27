/**
 * Captures a press's pointer for the element whose handler runs (`currentTarget`), where the environment can: a mouse
 * press has no implicit capture, and a press that carries something off its element must keep its moves when the
 * element slides away. A pointer the browser no longer knows, or no capture at all (jsdom), is left as it is; callers
 * that follow the window still get the moves.
 */
export function capturePointer(event: PointerEvent) {
  try {
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
  } catch {
    // Nothing to capture: the press goes on uncaptured.
  }
}

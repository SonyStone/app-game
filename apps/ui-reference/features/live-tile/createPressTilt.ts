import { createSignal } from 'solid-js';

/** Press feedback from tile-relative fractions. Bind release to up, cancel, leave and blur. */
export function createPressTilt() {
  const [point, setPoint] = createSignal<{ x: number; y: number }>();
  let pointer: number | undefined;

  /** Starts one primary press; fractions are clamped to the tile bounds. Keyboard presses use the centre. */
  function press(x = 0.5, y = 0.5, pointerId = -1) {
    if (pointer !== undefined) {
      return;
    }

    pointer = pointerId;
    setPoint({ x: Math.max(0, Math.min(1, x)) - 0.5, y: Math.max(0, Math.min(1, y)) - 0.5 });
  }

  /** Clears feedback for the initiating pointer, or unconditionally when no id is supplied. */
  function release(pointerId?: number) {
    if (pointerId !== undefined && pointerId !== pointer) {
      return;
    }

    pointer = undefined;
    setPoint(undefined);
  }

  return {
    press,
    release,
    pressed: () => point() !== undefined,
    rotationX: () => -(point()?.y ?? 0) * 14,
    rotationY: () => (point()?.x ?? 0) * 14,
    scale: () => (point() ? 0.96 : 1)
  };
}

import { adjustShape, type Point, type Shape } from './recognise';

/** Hold detection in CSS pixels, independent of DOM events, rendering and Solid ownership. */
export function createHoldToSnap(options: {
  /** Rest duration in milliseconds; defaults to Paint's 500 ms. */
  holdMs?: number;
  /** Distance from the rest anchor before restarting the timer; defaults to 4 CSS px. */
  tolerance?: number;
  /** Returns undefined when the stroke should remain freehand. Called once per rest. */
  recognise: (points: readonly Point[]) => Shape | undefined;
  /** Called synchronously on drawing, recognition, adjustment, release or cancellation. */
  onChange?: () => void;
}) {
  let points: Point[] = [];
  let shape: Shape | undefined;
  let base: Shape | undefined;
  let anchor: Point | undefined;
  let last: Point | undefined;
  let active = false;
  let constrained = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  return {
    /** Current stroke and fitted shape, retained on release, cleared on cancellation. */
    get points() {
      return points as readonly Point[];
    },
    /** Recognised geometry, retained after release. */
    get shape() {
      return shape;
    },
    /** Whether the drawing pointer is still down. */
    get active() {
      return active;
    },
    /** Starts a new stroke, replacing the previous result. */
    begin(point: Point) {
      if (disposed) {
        return;
      }

      stopTimer();
      points = [{ ...point }];
      base = shape = undefined;
      active = true;
      last = point;
      rest(point);
      options.onChange?.();
    },
    /** Adds a sample before recognition; afterwards adjusts the frozen fitted shape. */
    move(point: Point) {
      if (!active) {
        return;
      }

      last = point;
      if (base && anchor) {
        shape = adjustShape(base, anchor, point, constrained);
      } else {
        points.push({ ...point });
        if (!anchor || Math.hypot(point.x - anchor.x, point.y - anchor.y) > (options.tolerance ?? 4)) {
          rest(point);
        }
      }

      options.onChange?.();
    },
    /** A held Shift key or extra finger constrains the shape without changing its base fit. */
    constrain(value: boolean) {
      if (disposed) {
        return;
      }

      constrained = value;
      if (active && base && anchor && last) {
        shape = adjustShape(base, anchor, last, constrained);
        options.onChange?.();
      }
    },
    /** Commits the latest position immediately, with no pending animation frame to lose. */
    end() {
      if (disposed) {
        return;
      }

      stopTimer();
      active = false;
      options.onChange?.();
    },
    /** Abandons the stroke, as on Escape or pointercancel. */
    cancel() {
      if (disposed) {
        return;
      }

      stopTimer();
      active = false;
      points = [];
      shape = base = undefined;
      options.onChange?.();
    },
    /** Cancels timers without publishing state. Safe during owner disposal and safe to repeat. */
    dispose() {
      stopTimer();
      active = false;
      disposed = true;
    }
  };

  function stopTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  function rest(point: Point) {
    stopTimer();
    anchor = { ...point };
    timer = setTimeout(() => {
      timer = undefined;
      if (!active) {
        return;
      }

      base = options.recognise(points);
      if (base && anchor && last) {
        // The current endpoint, including tolerated jitter, becomes the adjustment anchor.
        anchor = { ...last };
        shape = adjustShape(base, anchor, last, constrained);
        options.onChange?.();
      }
    }, options.holdMs ?? 500);
  }
}

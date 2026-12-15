import { createSignal, onCleanup } from 'solid-js';

/** Owns a colour-sampling gesture. Create under a Solid owner; coordinates are local CSS pixels.
 * `pick` is the full-detail reader and runs only on release. `preview` reads a cheaper presented frame.
 * Null means no paint and never replaces the current colour. Rejections go to `onError`.
 */
export function createLoupe(options: {
  pick: (point: LoupePoint) => Promise<string | null>;
  preview: (point: LoupePoint) => Promise<string | null>;
  apply: (colour: string) => void;
  onError?: (error: unknown) => void;
}) {
  const [view, setView] = createSignal<{
    point: LoupePoint;
    pointerType: string;
    colour: string | null | undefined;
  }>();
  let disposed = false;
  let generation = 0;
  let contact: number | undefined;
  let session: { point: LoupePoint; pointerType: string; busy: boolean } | undefined;

  onCleanup(() => {
    disposed = true;
    session = undefined;
    contact = undefined;
    generation++;
  });

  function clear(invalidate = true) {
    session = undefined;
    contact = undefined;
    if (invalidate) {
      generation++;
    }

    setView(undefined);
  }

  async function sample() {
    const active = session;
    if (!active || active.busy || disposed) {
      return;
    }

    active.busy = true;
    const point = active.point;
    try {
      const colour = await options.preview(point);
      if (!disposed && session === active && active.point === point) {
        setView({ point, pointerType: active.pointerType, colour });
      }
    } catch (error) {
      if (!disposed && session === active) {
        options.onError?.(error);
      }
    } finally {
      active.busy = false;
      if (!disposed && session === active && active.point !== point) {
        void sample();
      }
    }
  }

  function follow(point: LoupePoint, pointerType: string) {
    if (disposed) {
      return;
    }

    if (session) {
      session.point = point;
    } else {
      session = { point, pointerType, busy: false };
    }

    setView((previous) => ({ point, pointerType, colour: previous?.colour }));
    void sample();
  }

  return {
    view,
    /** Hover previews never apply a colour; a held contact takes precedence. */
    hover(point: LoupePoint | undefined, pointerType = 'pen') {
      if (contact !== undefined || disposed) {
        return;
      }

      if (point) {
        follow(point, pointerType);
      } else {
        clear(false);
      }
    },
    /** Starts one contact; other pointers are ignored until it ends. */
    begin(point: LoupePoint, pointerType: string, pointerId: number) {
      if (contact !== undefined || disposed) {
        return false;
      }

      clear();
      contact = pointerId;
      follow(point, pointerType);
      return true;
    },
    move(point: LoupePoint, pointerId: number) {
      if (contact === pointerId && session) {
        follow(point, session.pointerType);
      }
    },
    /** Hides immediately, then applies the exact final sample if this gesture is still current. */
    async release(point: LoupePoint, pointerId: number) {
      if (contact !== pointerId || disposed) {
        return;
      }

      clear();
      const ended = generation;
      try {
        const colour = await options.pick(point);
        if (!disposed && generation === ended && colour !== null) {
          options.apply(colour);
        }
      } catch (error) {
        if (!disposed && generation === ended) {
          options.onError?.(error);
        }
      }
    },
    /** Cancels a matching contact, or all preview/pending work when no id is supplied. */
    cancel(pointerId?: number) {
      if (!disposed && (pointerId === undefined || contact === pointerId)) {
        clear();
      }
    }
  };
}

/** Position in the caller's local CSS pixels. */
export type LoupePoint = { x: number; y: number };

/** Computes a ring center. Touch sits above with a gap, then flips left or right near the top.
 * Clamps to the viewport, centering in dimensions smaller than the ring. Pen/mouse stay on the point where possible.
 * Defaults match Paint's 120 px ring and 40 px fingertip gap.
 */
export function placeLoupe(
  point: LoupePoint,
  pointerType: string,
  bounds: { width: number; height: number },
  size = 120,
  gap = 40
) {
  const radius = size / 2;
  let { x, y } = point;
  let side: 'center' | 'above' | 'left' | 'right' = 'center';
  if (pointerType === 'touch') {
    if (y >= size + gap) {
      y -= radius + gap;
      side = 'above';
    } else if (x >= size + gap) {
      x -= radius + gap;
      side = 'left';
    } else {
      x += radius + gap;
      side = 'right';
    }
  }

  const clamp = (value: number, length: number) =>
    length < size ? length / 2 : Math.max(radius, Math.min(length - radius, value));
  return { x: clamp(x, bounds.width), y: clamp(y, bounds.height), side };
}

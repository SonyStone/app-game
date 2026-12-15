import { createSignal, onCleanup } from 'solid-js';

/** Client-coordinate geometry for an equal-width horizontal strip. Right and bottom edges are exclusive. */
export type StripBounds = { left: number; top: number; width: number; height: number };

/** Pointer position in client coordinates. */
export type StripPoint = { x: number; y: number };

/**
 * Preview equal-width segments while one pointer is held; commit only on an inside release.
 * Items are snapshotted at press so history updates cannot change a gesture's choices.
 * The caller binds input, supplies current bounds, and cancels on blur or pointer cancellation.
 * Create under a Solid owner. Disposal invalidates commands without writing signals.
 */
export function createPeekStrip<T>(options: {
  /** Choices in visual order, read at press and for direct keyboard picks. */
  items: () => readonly T[];
  /** Called once on an inside release or direct pick, after clearing the preview. */
  onPick: (item: T) => void;
}) {
  const [preview, setPreview] = createSignal<{ index: number; item: T }>();
  let gesture: { pointerId: number; items: readonly T[] } | undefined;
  let disposed = false;

  onCleanup(() => {
    disposed = true;
    gesture = undefined;
  });

  function update(point: StripPoint, bounds: StripBounds) {
    const index = segmentAt(point, bounds, gesture!.items.length);
    setPreview(index === undefined ? undefined : { index, item: gesture!.items[index]! });
    return index;
  }

  return {
    preview,
    /** Starts only inside a populated strip; a second pointer cannot replace the first. */
    begin(point: StripPoint, bounds: StripBounds, pointerId: number) {
      if (disposed || gesture) {
        return false;
      }

      const items = [...options.items()];
      if (segmentAt(point, bounds, items.length) === undefined) {
        return false;
      }

      gesture = { pointerId, items };
      update(point, bounds);
      return true;
    },
    /** Leaving hides the preview; re-entering before release resumes it. */
    move(point: StripPoint, bounds: StripBounds, pointerId: number) {
      if (!disposed && gesture?.pointerId === pointerId) {
        update(point, bounds);
      }
    },
    /** Uses the release position, even if no move event preceded it. */
    release(point: StripPoint, bounds: StripBounds, pointerId: number) {
      if (disposed || gesture?.pointerId !== pointerId) {
        return false;
      }

      const index = segmentAt(point, bounds, gesture.items.length);
      const items = gesture.items;
      gesture = undefined;
      setPreview(undefined);
      if (index === undefined) {
        return false;
      }

      options.onPick(items[index]!);
      return true;
    },
    /** Omit pointerId to cancel unconditionally, for Escape or window blur. */
    cancel(pointerId?: number) {
      if (disposed || (pointerId !== undefined && gesture?.pointerId !== pointerId)) {
        return;
      }

      gesture = undefined;
      setPreview(undefined);
    },
    /** Immediate keyboard/assistive activation; unavailable during a pointer gesture. */
    pick(index: number) {
      const items = options.items();
      if (disposed || gesture || !Number.isInteger(index) || index < 0 || index >= items.length) {
        return false;
      }

      options.onPick(items[index]!);
      return true;
    }
  };
}

/** Returns the horizontal segment under the pointer, or undefined outside or for empty/zero-sized strips. */
export function segmentAt(point: StripPoint, bounds: StripBounds, count: number): number | undefined {
  const x = (point.x - bounds.left) / bounds.width;
  const y = (point.y - bounds.top) / bounds.height;
  if (
    bounds.width <= 0 ||
    bounds.height <= 0 ||
    !Number.isInteger(count) ||
    count <= 0 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < 0 ||
    x >= 1 ||
    y < 0 ||
    y >= 1
  ) {
    return undefined;
  }

  return Math.floor(x * count);
}

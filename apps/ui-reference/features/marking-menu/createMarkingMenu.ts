import { createSignal, untrack, type Accessor } from 'solid-js';

/** Owns a standalone radial choice under a Solid owner. Coordinates are local CSS pixels.
 * The caller opens after a hold or secondary press, renders the ring, and binds pointer events.
 * A flick uses the original press even when the visible center is clamped at an edge.
 */
export function createMarkingMenu(options: {
  items: Accessor<readonly MarkingItem[]>;
  /** Positive number of equally spaced slots, clockwise from the top. Defaults to eight. */
  slots?: number;
}) {
  const slots = options.slots ?? 8;
  const [center, setCenter] = createSignal<Point>();
  const [highlighted, setHighlighted] = createSignal<string>();
  let opened = false;
  let drag: { pointerId: number; origin: Point } | undefined;

  function close() {
    opened = false;
    drag = undefined;
    setCenter(undefined);
    setHighlighted(undefined);
  }

  function choose(id: string) {
    const item = untrack(options.items).find((item) => item.id === id && !item.disabled);
    if (!opened || !item) {
      return false;
    }

    close();
    item.run();
    return true;
  }

  return {
    center,
    highlighted,
    /** Opens a clamped ring. Omit pointerId for keyboard or direct-tap mode. */
    open(at: Point, bounds: { width: number; height: number }, pointerId?: number) {
      opened = true;
      drag = pointerId === undefined ? undefined : { pointerId, origin: at };
      setCenter(clampCenter(at, bounds));
      setHighlighted(undefined);
    },
    close,
    /** Closes before running an enabled item; returns whether it ran. */
    choose,
    /** Only the initiating pointer can highlight a direction. */
    move(point: Point, pointerId: number) {
      if (drag?.pointerId !== pointerId) {
        return;
      }

      setHighlighted(itemAt(point, drag.origin, untrack(options.items), slots)?.id);
    },
    /** Re-evaluates the final point. An empty/disabled direction keeps the ring open for taps. */
    release(point: Point, pointerId: number) {
      if (drag?.pointerId !== pointerId) {
        return false;
      }

      const item = itemAt(point, drag.origin, untrack(options.items), slots);
      drag = undefined;
      setHighlighted(undefined);
      return item ? choose(item.id) : false;
    },
    /** Cancels only the initiating pointer, without running an action. */
    cancel(pointerId: number) {
      if (drag?.pointerId === pointerId) {
        close();
      }
    },
    /** Names direct focus/hover without selecting an item. */
    highlight(id?: string) {
      setHighlighted(untrack(options.items).find((item) => item.id === id && !item.disabled)?.id);
    }
  };
}

/** One enabled or disabled command at a fixed clockwise slot. Missing slots stay empty. */
export type MarkingItem = {
  id: string;
  label: string;
  slot: number;
  disabled?: boolean;
  run: () => void;
};

/** A point in the caller's coordinate system. */
export type Point = { x: number; y: number };

/** Demo geometry: the 8 px buffer beyond the center radius matches Paint's picker. */
export const markingLayout = { centerRadius: 22, deadZone: 8, radius: 72, item: 40, reach: 98 } as const;

/** Nearest slot to a clockwise angle from north in radians; exact half-slots round clockwise. */
export function slotAt(angle: number, slots = 8) {
  return ((Math.round(angle / ((Math.PI * 2) / slots)) % slots) + slots) % slots;
}

/** Directional hit test with no outer radius. Disabled and missing slots never match. */
export function itemAt(point: Point, origin: Point, items: readonly MarkingItem[], slots = 8) {
  const dx = point.x - origin.x;
  const dy = point.y - origin.y;
  if (Math.hypot(dx, dy) < markingLayout.centerRadius + markingLayout.deadZone) {
    return undefined;
  }

  return items.find((item) => item.slot === slotAt(Math.atan2(dx, -dy), slots) && !item.disabled);
}

/** Keeps the whole ring within a box at least twice reach in each dimension. */
export function clampCenter(point: Point, bounds: { width: number; height: number }) {
  const clamp = (value: number, size: number) =>
    size < markingLayout.reach * 2
      ? size / 2
      : Math.max(markingLayout.reach, Math.min(size - markingLayout.reach, value));
  return { x: clamp(point.x, bounds.width), y: clamp(point.y, bounds.height) };
}

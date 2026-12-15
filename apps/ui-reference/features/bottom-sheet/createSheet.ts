import { createSignal } from 'solid-js';

/**
 * Headless detent state extracted from Paint. Supply nonempty, ascending heights in CSS pixels.
 * The selected detent follows responsive geometry; a drag is clamped between the outer stops.
 * Positive release velocity raises the sheet. Motion styling and input binding belong to the caller.
 */
export function createSheet(detents: () => readonly [number, ...number[]]) {
  const [index, setIndex] = createSignal(0);
  const [dragHeight, setDragHeight] = createSignal<number>();
  const height = () => {
    const stops = detents();
    return Math.max(stops[0], Math.min(stops.at(-1)!, dragHeight() ?? stops[index()] ?? stops[0]));
  };
  const to = (next: number) => {
    setIndex(Math.max(0, Math.min(detents().length - 1, next)));
    setDragHeight(undefined);
  };

  return {
    height,
    index,
    detents,
    dragging: () => dragHeight() !== undefined,
    /** Selects a detent by index, clamped to the available range. */
    to,
    /** Follows the pointer without a transition; height is clamped on read. */
    follow: (next: number) => setDragHeight(next),
    /** Settles using CSS pixels/ms, or the nearest detent for a slow/cancelled release. */
    settle(velocity = 0) {
      const stops = detents();
      to(stops.indexOf(chooseSheetStop(height(), stops, velocity)));
    }
  };
}

/**
 * Paint's stop rule: above 0.3 px/ms choose the first stop in the fling direction,
 * allowing 4 px of resting slack; otherwise choose the nearest, ties toward the lower stop.
 * Stops must be nonempty, finite and ascending; positive velocity means upward.
 */
export function chooseSheetStop(height: number, stops: readonly [number, ...number[]], velocity: number) {
  if (velocity > 0.3) {
    return stops.find((stop) => stop >= height - 4) ?? stops.at(-1)!;
  }

  if (velocity < -0.3) {
    return [...stops].reverse().find((stop) => stop <= height + 4) ?? stops[0];
  }

  return stops.reduce((best, stop) => (Math.abs(stop - height) < Math.abs(best - height) ? stop : best));
}

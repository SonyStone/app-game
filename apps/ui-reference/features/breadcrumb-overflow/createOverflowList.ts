import { createResizeObserver } from '@solid-primitives/resize-observer';
import { createMemo, createSignal, type Accessor } from 'solid-js';

/** Measured overflow list. Supply border-box probes in item order, without gaps or margins. */
export type OverflowListOptions<T> = {
  /** Reactive collection; probes must follow the same order. */
  items: Accessor<readonly T[]>;
  /** Defaults to start, preserving the most local crumbs. */
  collapseFrom?: Accessor<'start' | 'end'>;
  /** Defaults to one. This minimum wins even when the container is too small. */
  minimumVisible?: Accessor<number>;
  /** Available content box, without horizontal padding. */
  container: Accessor<HTMLElement | undefined>;
  /** Permanently rendered, inert measurement copies, including hidden items. */
  measurements: Accessor<readonly HTMLElement[]>;
  /** A permanently rendered copy of the overflow button, independent of hidden count. */
  overflowMeasurement: Accessor<HTMLElement | undefined>;
  /** Gap between rendered entries, in pixels; defaults to zero. */
  gap?: number;
};

/** Observes stable measurement copies, so partition changes never feed back into measured widths. Owner disposes observation. */
export function createOverflowList<T>(options: OverflowListOptions<T>) {
  const [measurement, setMeasurement] = createSignal({ available: Infinity, widths: [] as number[], overflow: 0 });
  createResizeObserver(
    () =>
      [options.container(), ...options.measurements(), options.overflowMeasurement()].filter(
        (element): element is HTMLElement => !!element
      ),
    () => {
      setMeasurement({
        available: options.container()?.clientWidth ?? Infinity,
        widths: options.measurements().map((element) => element.getBoundingClientRect().width),
        overflow: options.overflowMeasurement()?.getBoundingClientRect().width ?? 0
      });
    }
  );
  return createMemo(() => {
    const items = options.items();
    const measured = measurement();
    const count =
      measured.widths.length === items.length
        ? visibleCount(
            measured.widths,
            measured.available,
            measured.overflow,
            options.collapseFrom?.() ?? 'start',
            options.minimumVisible?.() ?? 1,
            options.gap ?? 0
          )
        : items.length;
    const start = (options.collapseFrom?.() ?? 'start') === 'start';
    return {
      visible: start ? items.slice(items.length - count) : items.slice(0, count),
      overflow: start ? items.slice(0, items.length - count) : items.slice(count)
    };
  });
}

/** Largest contiguous prefix/suffix that fits, reserving the menu only when needed. Minimum wins over fit. Widths and gap must be nonnegative. */
export function visibleCount(
  widths: readonly number[],
  available: number,
  overflowWidth: number,
  collapseFrom: 'start' | 'end' = 'start',
  minimumVisible = 1,
  gap = 0
): number {
  const length = widths.length;
  if (widths.reduce((sum, width) => sum + width, 0) + Math.max(0, length - 1) * gap <= available) {
    return length;
  }
  const minimum = Math.min(length, Math.max(0, Math.floor(minimumVisible)));
  let width = overflowWidth;
  let count = 0;
  while (count < length - 1) {
    const next = widths[collapseFrom === 'start' ? length - count - 1 : count]!;
    if (width + gap + next > available) {
      break;
    }
    width += gap + next;
    count++;
  }
  return Math.max(minimum, count);
}

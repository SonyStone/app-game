import type { ViewSize } from '@app-game/paint-core/camera';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createMemo, type Accessor } from 'solid-js';

/**
 * Tracks the CSS size of the drawing stage, which the canvas fills, with a ResizeObserver. While the stage is not
 * mounted, or has no layout box yet (a zero width or height, as a stage just attached reads before the browser lays
 * it out), it reports `unmeasuredViewSize`, 1×1, which `isViewMeasured` tells apart from a real size. Must be created
 * within a Solid owner; observation stops when it is disposed or the stage is removed.
 */
export function createViewSize(stage: Accessor<HTMLElement | undefined>): Accessor<ViewSize> {
  const element = createElementSize(stage);
  return createMemo(
    () =>
      element.clientWidth && element.clientHeight
        ? { width: element.clientWidth, height: element.clientHeight }
        : unmeasuredViewSize,
    {
      // A real 1×1 box and the 1×1 placeholder differ: compare measuredness too, or the stage would stay unmeasured.
      equals: (a, b) => isViewMeasured(a) === isViewMeasured(b) && a.width === b.width && a.height === b.height
    }
  );
}

/**
 * The size `createViewSize` reports while the stage is not measured: one CSS pixel square, so layouts stay finite.
 * Layout drawn from it is a placeholder, not a first frame to animate from.
 */
export const unmeasuredViewSize: ViewSize = Object.freeze({ width: 1, height: 1 });

/** Whether `size`, as `createViewSize` reports it, is the stage's measured size rather than `unmeasuredViewSize`. */
export function isViewMeasured(size: ViewSize) {
  return size !== unmeasuredViewSize;
}

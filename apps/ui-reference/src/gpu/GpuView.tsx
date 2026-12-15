import { createGpuCanvas, type GpuContext } from '@app-game/solid-gpu/gpu/context';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createEffect, createMemo, createSignal, untrack } from 'solid-js';
import { sharedGpu } from './sharedGpu';

/**
 * A canvas that fills its box and is drawn with WebGPU through TypeGPU, on the page's one shared device.
 *
 * `renderer` runs once the device and the canvas are ready, with the configured canvas, and returns the frame's draw
 * function. The view calls it whenever `state` or the canvas size changes, with the backing store already sized to the
 * box at the screen's pixel ratio; `state` is read reactively, so a demo passes every signal its frame depends on and
 * an animated demo puts the time there. Nothing draws between changes. Without WebGPU, the error reaches the stage's
 * error boundary.
 *
 * The canvas takes no pointer input of its own: a demo lays DOM or SVG hit targets over it, which carry the parts a
 * story points at, focus and labels.
 */
export function GpuView<T>(props: {
  state: () => T;
  renderer: (gpu: GpuContext) => (state: T, view: GpuViewport) => void;
  class?: string;
}) {
  const [canvas, setCanvas] = createSignal<HTMLCanvasElement>();
  const size = createElementSize(canvas);
  const gpu = createMemo(() => sharedGpu());
  const draw = createMemo(() => {
    const element = canvas();
    if (!element) {
      return undefined;
    }

    const configured = createGpuCanvas(gpu(), element);
    if (configured.isErr()) {
      throw new Error(configured.error.message, { cause: configured.error });
    }

    return untrack(() => props.renderer(configured.value));
  });

  createEffect(
    () => ({ element: canvas(), draw: draw(), state: props.state(), width: size.width ?? 0, height: size.height ?? 0 }),
    ({ element, draw, state, width, height }) => {
      if (!draw || !element || width === 0 || height === 0) {
        return;
      }

      const pixelRatio = window.devicePixelRatio || 1;
      const backingWidth = Math.max(1, Math.round(width * pixelRatio));
      const backingHeight = Math.max(1, Math.round(height * pixelRatio));
      if (element.width !== backingWidth || element.height !== backingHeight) {
        element.width = backingWidth;
        element.height = backingHeight;
      }

      draw(state, { width, height, pixelRatio });
    }
  );

  return <canvas ref={setCanvas} class={props.class} style={{ display: 'block' }} aria-hidden="true" />;
}

/** The canvas box a frame is drawn for: its CSS size, and the device pixels per CSS pixel of its backing store. */
export type GpuViewport = { width: number; height: number; pixelRatio: number };

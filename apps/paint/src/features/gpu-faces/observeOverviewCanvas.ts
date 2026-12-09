import type { ViewSize } from '@app-game/paint-core/camera';
import { makeTimer } from '@solid-primitives/timer';
import { observePaintCanvas, paintCanvasVersion } from '../../shared/paintCanvasUpdates';

/**
 * Samples before the main canvas's swapchain expires. Replays the cache on attach and requests a frame if stale
 * or empty. If a burst ends on a skipped present, requests one more frame after the burst.
 *
 * `requestFrame` returns `false` when the engine could not take the request (for example while it switches); the
 * request is then retried after another interval. A failed capture retries once per failure streak, so a canvas that
 * cannot be sampled never turns into steady engine traffic. Known lag: after pen-up the renderer holds its preview
 * while pages refine and a same-camera redraw does not present, so the overview can trail the canvas by up to one
 * interval until refinement presents.
 */
export function observeMainCanvas(
  source: HTMLCanvasElement,
  receive: (frame: HTMLCanvasElement) => void,
  size: () => ViewSize,
  requestFrame: () => boolean
) {
  let sample = mainSamples.get(source);
  if (!sample) {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) {
      return { stop() {} };
    }

    sample = { canvas, context, version: undefined, nextCapture: -Infinity, warned: false };
    mainSamples.set(source, sample);
  }

  const cached = sample;
  let cancelFrameRequest: (() => void) | undefined;
  /** Whether the current streak of failed captures already asked for one more frame. */
  let retriedFailure = false;
  const unsubscribe = observePaintCanvas(source, onPresent);
  if (cached.version !== undefined) {
    receive(cached.canvas);
  }

  if (cached.version !== paintCanvasVersion(source) || needsResize()) {
    if (performance.now() >= cached.nextCapture) {
      if (!requestFrame()) {
        scheduleFrame();
      }
    } else {
      scheduleFrame();
    }
  }

  return {
    stop() {
      unsubscribe();
      cancelFrameRequest?.();
    },
    resize() {
      if (needsResize()) {
        scheduleFrame();
      }
    }
  };

  function onPresent(version: number) {
    const now = performance.now();
    if (now < cached.nextCapture) {
      // During a failure streak only an eligible natural present may capture; asking again would poll the engine.
      if (!retriedFailure) {
        scheduleFrame();
      }

      return;
    }

    cancelFrameRequest?.();
    cancelFrameRequest = undefined;
    cached.nextCapture = now + overviewInterval;
    if (capture(source, cached, version, sampleDimensions(source, size()))) {
      retriedFailure = false;
      receive(cached.canvas);
      return;
    }

    if (!retriedFailure) {
      retriedFailure = true;
      scheduleFrame();
    }
  }

  /** Wait for presents to go quiet so a natural frame can satisfy the refresh first. */
  function scheduleFrame() {
    cancelFrameRequest?.();
    cancelFrameRequest = makeTimer(() => {
      cancelFrameRequest = undefined;
      if (!requestFrame()) {
        scheduleFrame();
      }
    }, Math.ceil(overviewInterval), setTimeout);
  }

  function needsResize() {
    const { width, height } = sampleDimensions(source, size());
    return cached.canvas.width !== width || cached.canvas.height !== height;
  }
}

/** Waits for the worker's placeholder canvas to publish before handing it to the throttled GPU face. */
export function observeWorkerCanvas(canvas: HTMLCanvasElement, receive: (frame: HTMLCanvasElement) => void): () => void {
  let cancel: (() => void) | undefined;
  const stop = observePaintCanvas(canvas, () => schedule());
  schedule();
  return () => {
    stop();
    cancel?.();
  };

  function schedule() {
    if (cancel) {
      return;
    }

    const frame = requestAnimationFrame(() => {
      cancel = makeTimer(() => {
        cancel = undefined;
        receive(canvas);
      }, 0, setTimeout);
    });
    cancel = () => cancelAnimationFrame(frame);
  }
}

type MainSample = {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
  version: number | undefined;
  nextCapture: number;
  warned: boolean;
};
const mainSamples = new WeakMap<HTMLCanvasElement, MainSample>();

/** Limit overview captures and uploads to about 15 per second. */
export const overviewInterval = 1000 / 15;

function sampleDimensions(source: HTMLCanvasElement, size: ViewSize): ViewSize {
  return { width: Math.min(size.width, source.width), height: Math.min(size.height, source.height) };
}

function capture(source: HTMLCanvasElement, sample: MainSample, version: number, { width, height }: ViewSize) {
  if (!width || !height) {
    return false;
  }

  const { canvas, context } = sample;
  try {
    if (canvas.width !== width || canvas.height !== height) {
      sample.version = undefined;
      canvas.width = width;
      canvas.height = height;
    }

    context.globalCompositeOperation = 'copy';
    context.drawImage(source, 0, 0, width, height);
    sample.version = version;
    return true;
  } catch (error) {
    if (!sample.warned) {
      sample.warned = true;
      console.warn('Could not sample the displayed paint canvas.', error);
    }

    return false;
  }
}

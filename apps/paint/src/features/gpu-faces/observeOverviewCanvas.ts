import { makeTimer } from '@solid-primitives/timer';
import { observePaintCanvas, paintCanvasVersion } from '../engine/paintCanvasUpdates';

/** Samples before the main canvas's swapchain expires. Replays the canvas's cache and requests one frame if stale or empty. */
export function observeMainCanvas(
  source: HTMLCanvasElement,
  receive: (frame: HTMLCanvasElement) => void,
  requestFrame: () => void
): () => void {
  let sample = mainSamples.get(source);
  if (!sample) {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) {
      return () => {};
    }

    sample = { canvas, context, version: undefined };
    mainSamples.set(source, sample);
  }

  const cached = sample;
  const stop = observePaintCanvas(source, (version) => {
    if (cached.version !== version && !capture(source, cached, version)) {
      return;
    }

    receive(cached.canvas);
  });
  if (cached.version !== undefined) {
    receive(cached.canvas);
  }

  if (cached.version !== paintCanvasVersion(source)) {
    requestFrame();
  }

  return stop;
}

/** Waits for the worker's placeholder canvas to publish before handing it to the throttled GPU face. */
export function observeWorkerCanvas(canvas: HTMLCanvasElement, receive: (frame: HTMLCanvasElement) => void): () => void {
  let cancel: (() => void) | undefined;
  const stop = observePaintCanvas(canvas, schedule);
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

type MainSample = { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D; version: number | undefined };
const mainSamples = new WeakMap<HTMLCanvasElement, MainSample>();

/** Bound the cost per main-thread render, independently of the overview's mounted size or display DPR. */
const maxSampleEdge = 320;

function capture(source: HTMLCanvasElement, sample: MainSample, version: number) {
  if (!source.width || !source.height) {
    return false;
  }

  const { canvas, context } = sample;
  const scale = Math.min(1, maxSampleEdge / Math.max(source.width, source.height));
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  try {
    context.globalCompositeOperation = 'copy';
    context.drawImage(source, 0, 0, width, height);
    sample.version = version;
    return true;
  } catch (error) {
    console.warn('Could not sample the displayed paint canvas.', error);
    return false;
  }
}

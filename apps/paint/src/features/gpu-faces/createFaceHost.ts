import { createGpuRoot, type GpuRoot } from '@app-game/solid-gpu/gpu';
import { makeTimer } from '@solid-primitives/timer';
import { createEffect, createMemo, createRoot, untrack, type Accessor } from 'solid-js';
import type { FaceMode } from '../developer/createDeveloperSettings';
import type { Face, FaceRecipe } from './defineFaceRecipe';
import { faceRecipes } from './faceRecipes';

/** The faces sharing a canvas and a key that changes when their geometry or recipe inputs change. */
export type FaceLayout = {
  width: number;
  height: number;
  overlay: boolean;
  faces: Face[];
  signature: string;
};

/** Owns the UI-only GPU device and canvases. After device loss, the latest layout is replayed on the new root. */
export function createFaceHost(options: {
  mode: Accessor<FaceMode>;
  source: Accessor<HTMLCanvasElement | undefined>;
  /** Subscribes to updates of the displayed source and returns a disposer. */
  observeSource: (canvas: HTMLCanvasElement, receive: (frame: HTMLCanvasElement | HTMLVideoElement) => void) => () => void;
  recipes?: readonly FaceRecipe[];
}) {
  let layouts: ReadonlyMap<HTMLElement, FaceLayout> = new Map();
  let presentation: ReturnType<typeof createPresentation> | undefined;

  const enabled = createMemo(() => options.mode() !== 'dom');
  createEffect(
    enabled,
    (enabled) => {
      if (!enabled) {
        return;
      }

      return createRoot((dispose) => {
        const state = createGpuRoot(() => 0);
        createEffect(options.source, (source) => presentation?.setSource(source));
        createEffect(state, (ready) => {
          if (ready.status === 'error') {
            console.warn('GPU faces are unavailable.', ready.error.message);
          }

          if (ready.status !== 'ready') {
            return;
          }

          let current: ReturnType<typeof createPresentation> | undefined;
          try {
            current = createPresentation(ready.gpu, options);
            presentation = current;
            current.setSource(untrack(options.source));
            current.update(layouts);
          } catch (error) {
            reportError(error);
          }

          return () => {
            presentation = undefined;
            current?.destroy();
          };
        });
        return dispose;
      });
    }
  );

  return {
    /** Reconciles presentation canvases after the board has measured its anchors. */
    update(targets: ReadonlyMap<HTMLElement, FaceLayout>) {
      layouts = targets;
      presentation?.update(targets);
    }
  };
}

function createPresentation(gpu: GpuRoot, { observeSource, recipes = faceRecipes }: Parameters<typeof createFaceHost>[0]) {
  const { root, device, signal } = gpu;
  const format = navigator.gpu.getPreferredCanvasFormat();
  const prepared = new Map<string, ReturnType<FaceRecipe['prepare']>>();
  const targets = new Map<HTMLElement, Target>();
  const image = createOverviewImage(device);
  let cancelDraw: (() => void) | undefined;
  let stopObserving: (() => void) | undefined;
  let source: HTMLCanvasElement | undefined;
  let sampleSource: HTMLCanvasElement | HTMLVideoElement | undefined;
  let sampleSize = { width: 0, height: 0 };
  let samplePending = false;
  let nextSample = 0;
  let retry = true;
  let stopped = signal.aborted;
  signal.addEventListener('abort', destroy, { once: true });
  document.addEventListener('visibilitychange', visibilityChanged);

  return { update, setSource, destroy };

  function update(layouts: ReadonlyMap<HTMLElement, FaceLayout>) {
    if (stopped) {
      return;
    }

    for (const [host, target] of targets) {
      const layout = layouts.get(host);
      if (!fits(layout, device.limits.maxTextureDimension2D) || target.overlay !== layout.overlay) {
        releaseCanvas(target);
        targets.delete(host);
      }
    }

    for (const [host, layout] of layouts) {
      if (!fits(layout, device.limits.maxTextureDimension2D)) {
        continue;
      }

      const previous = targets.get(host);
      if (
        previous?.signature === layout.signature &&
        previous.canvas.width === layout.width &&
        previous.canvas.height === layout.height
      ) {
        continue;
      }

      try {
        const target = previous ?? attachCanvas(host, layout.overlay, device, format);
        if (!target) {
          continue;
        }

        targets.set(host, target);
        if (target.canvas.width !== layout.width) {
          target.canvas.width = layout.width;
        }

        if (target.canvas.height !== layout.height) {
          target.canvas.height = layout.height;
        }

        const faces = layout.faces.filter((face) => rectFits(face, target.canvas)).flatMap(bindFace);
        target.signature = layout.signature;
        target.faces = faces;
        target.live = faces.some((face) => face.live);
        target.dirty = true;
      } catch (error) {
        reportError(error);
        const target = targets.get(host);
        if (target) {
          releaseCanvas(target);
          targets.delete(host);
        }
      }
    }

    updateSampleSize();
    retry = true;
    schedule();
  }

  function bindFace(face: Face): DrawFace[] {
    const recipe = recipes.find(({ id }) => id === face.recipe);
    if (!recipe) {
      return [];
    }

    try {
      let bind = prepared.get(recipe.id);
      if (!bind) {
        bind = recipe.prepare(root, format);
        prepared.set(recipe.id, bind);
      }

      return [{ rect: face, live: !!recipe.live, draw: bind(face) }];
    } catch (error) {
      console.warn(`Could not prepare GPU face ${recipe.id}.`, error);
      return [];
    }
  }

  function setSource(canvas: HTMLCanvasElement | undefined) {
    if (stopped || source === canvas) {
      return;
    }

    source = canvas;
    sampleSource = canvas;
    observeCurrentSource();
    for (const target of targets.values()) {
      target.dirty ||= target.live;
    }

    image.destroy();
    requestSample();
  }

  function updateSampleSize() {
    let width = 0;
    let height = 0;
    for (const target of targets.values()) {
      for (const { rect, live } of target.faces) {
        if (live) {
          width = Math.max(width, rect.width);
          height = Math.max(height, rect.height);
        }
      }
    }

    if (sampleSize.width === width && sampleSize.height === height) {
      return;
    }

    const wasLive = sampleSize.width > 0;
    sampleSize = { width, height };
    if (wasLive !== (width > 0)) {
      observeCurrentSource();
    }

    if (width > 0) {
      requestSample();
    } else {
      samplePending = false;
      sampleSource = source;
      image.destroy();
    }
  }

  function observeCurrentSource() {
    stopObserving?.();
    stopObserving = undefined;
    if (source && sampleSize.width > 0) {
      try {
        stopObserving = observeSource(source, (frame) => {
          sampleSource = frame;
          requestSample();
        });
      } catch (error) {
        reportError(error);
      }
    }
  }

  function requestSample() {
    samplePending = !!source && sampleSize.width > 0;
    retry = true;
    schedule();
  }

  function visibilityChanged() {
    if (document.hidden) {
      cancelDraw?.();
      cancelDraw = undefined;
    } else {
      retry = true;
      schedule();
    }
  }

  function schedule(retryDelay = 0) {
    if (stopped || document.hidden) {
      return;
    }

    const dirty = Array.from(targets.values()).some((target) => target.dirty);
    if (!dirty && !samplePending) {
      cancelDraw?.();
      cancelDraw = undefined;
      return;
    }

    if (cancelDraw) {
      return;
    }

    const delay = dirty ? 0 : Math.ceil(nextSample - performance.now());
    cancelDraw = makeTimer(drawWhenPresented, Math.max(retryDelay, delay), setTimeout);
  }

  function drawWhenPresented() {
    if (!samplePending || sampleSource instanceof HTMLVideoElement || performance.now() < nextSample) {
      draw();
      return;
    }

    // A status message can run before the browser publishes the new canvas image. Sample after a rendering turn.
    const frame = requestAnimationFrame(() => {
      cancelDraw = makeTimer(draw, 0, setTimeout);
    });
    cancelDraw = () => cancelAnimationFrame(frame);
  }

  function draw() {
    cancelDraw = undefined;
    if (stopped || document.hidden) {
      return;
    }

    let failed = false;
    try {
      const now = performance.now();
      if (samplePending && now >= nextSample) {
        nextSample = now + overviewInterval;
        image.copy(sampleSource, sampleSize.width, sampleSize.height);
        samplePending = false;
        for (const target of targets.values()) {
          target.dirty ||= target.live;
        }
      }

      render();
    } catch (error) {
      reportError(error);
      failed = true;
    } finally {
      if (!failed) {
        schedule();
      } else if (retry) {
        // A temporary canvas or device failure gets one retry. New layout or source updates can retry again.
        retry = false;
        schedule(Math.ceil(overviewInterval));
      }
    }
  }

  function render() {
    const dirty = Array.from(targets.values()).filter((target) => target.dirty);
    if (dirty.length === 0) {
      return;
    }

    const encoder = device.createCommandEncoder();
    let removedFace = false;
    for (const target of dirty) {
      const pass = encoder.beginRenderPass({
        colorAttachments: [{
          view: target.context.getCurrentTexture().createView(),
          loadOp: 'clear',
          clearValue: [0, 0, 0, 0],
          storeOp: 'store'
        }]
      });
      target.faces = target.faces.filter(({ rect, draw }) => {
        try {
          pass.setViewport(rect.x, rect.y, rect.width, rect.height, 0, 1);
          pass.setScissorRect(rect.x, rect.y, rect.width, rect.height);
          draw(pass, image.view());
          return true;
        } catch (error) {
          console.warn(`Could not draw GPU face ${rect.recipe}.`, error);
          removedFace = true;
          return false;
        }
      });

      pass.end();
      target.live = target.faces.some((face) => face.live);
    }

    device.queue.submit([encoder.finish()]);
    for (const target of dirty) {
      target.dirty = false;
    }

    if (removedFace) {
      updateSampleSize();
    }
  }

  function destroy() {
    stopped = true;
    signal.removeEventListener('abort', destroy);
    document.removeEventListener('visibilitychange', visibilityChanged);
    cancelDraw?.();
    stopObserving?.();
    image.destroy();
    for (const target of targets.values()) {
      releaseCanvas(target);
    }

    targets.clear();
  }
}

type DrawFace = { rect: Face; live: boolean; draw: ReturnType<ReturnType<FaceRecipe['prepare']>> };
type Target = {
  canvas: HTMLCanvasElement;
  context: GPUCanvasContext;
  overlay: boolean;
  signature: string;
  faces: DrawFace[];
  dirty: boolean;
  live: boolean;
};

function attachCanvas(host: HTMLElement, overlay: boolean, device: GPUDevice, format: GPUTextureFormat): Target | undefined {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('webgpu');
  if (!context) {
    return;
  }

  canvas.setAttribute('aria-hidden', 'true');
  canvas.dataset.gpuFaces = overlay ? 'overlay' : 'canvas';
  canvas.style.cssText = overlay
    ? 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none'
    : 'display:block;width:100%;height:100%;pointer-events:none';
  const target = { canvas, context, overlay, signature: '', faces: [], dirty: false, live: false };
  try {
    context.configure({ device, format, alphaMode: 'premultiplied' });
    host.append(canvas);
    return target;
  } catch (error) {
    releaseCanvas(target);
    throw error;
  }
}

function releaseCanvas({ canvas, context }: Target) {
  try {
    context.unconfigure();
  } catch (error) {
    reportError(error);
  } finally {
    canvas.remove();
  }
}

function fits(layout: FaceLayout | undefined, limit: number): layout is FaceLayout {
  return !!layout && Number.isSafeInteger(layout.width) && Number.isSafeInteger(layout.height) &&
    layout.width > 0 && layout.height > 0 && layout.width <= limit && layout.height <= limit;
}

/** WebGPU requires a whole, nonempty backing-pixel rectangle inside the render attachment. */
function rectFits({ x, y, width, height }: Face, canvas: HTMLCanvasElement) {
  return Number.isSafeInteger(x) && Number.isSafeInteger(y) && Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) && x >= 0 && y >= 0 && width >= 1 && height >= 1 &&
    width <= canvas.width - x && height <= canvas.height - y;
}

function reportError(error: unknown) {
  console.warn('Could not present GPU faces.', error);
}

/** Owns a copy of the displayed canvas on the face device, including worker presentations published to the DOM. */
function createOverviewImage(device: GPUDevice) {
  let snapshot: HTMLCanvasElement | undefined;
  let context: CanvasRenderingContext2D | null | undefined;
  let texture: GPUTexture | undefined;
  let view: GPUTextureView | undefined;
  return { copy, view: () => view, destroy };

  function copy(frame: HTMLCanvasElement | HTMLVideoElement | undefined, faceWidth: number, faceHeight: number) {
    const canvas = frame instanceof HTMLCanvasElement ? frame : undefined;
    const video = frame instanceof HTMLVideoElement ? frame : undefined;
    const frameWidth = video?.videoWidth ?? canvas?.width ?? 0;
    const frameHeight = video?.videoHeight ?? canvas?.height ?? 0;
    if (!frame || (canvas && !canvas.isConnected) || !frameWidth || !frameHeight) {
      destroy();
      return;
    }

    // The 2D snapshot bridges devices at the overview's backing resolution, including frames from a worker canvas.
    snapshot ??= document.createElement('canvas');
    context ??= snapshot.getContext('2d');
    if (!context) {
      return;
    }

    const width = Math.min(faceWidth, frameWidth);
    const height = Math.min(faceHeight, frameHeight);
    const size = { width, height };
    if (texture?.width !== width || texture.height !== height) {
      texture?.destroy();
      texture = view = undefined;
      snapshot.width = width;
      snapshot.height = height;
      texture = device.createTexture({
        size,
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT
      });
    }

    context.clearRect(0, 0, width, height);
    context.drawImage(frame, 0, 0, width, height);
    device.queue.copyExternalImageToTexture({ source: snapshot }, { texture, premultipliedAlpha: true }, size);
    view ??= texture.createView();
  }

  function destroy() {
    try {
      texture?.destroy();
    } catch (error) {
      reportError(error);
    }

    texture = view = context = snapshot = undefined;
  }
}

/** Limit cross-device copies to 15 per second, only while at least one overview is visible. */
const overviewInterval = 1000 / 15;

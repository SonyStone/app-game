import { createGpuRoot, type GpuRoot } from '@app-game/solid-gpu/gpu';
import { makeTimer } from '@solid-primitives/timer';
import { createEffect, createMemo, createRoot, getOwner, runWithOwner, untrack, type Accessor } from 'solid-js';
import type { FaceMode } from '../developer';
import type { Face, FaceRecipe } from './defineFaceRecipe';
import { faceRecipes } from './faceRecipes';
import { overviewInterval } from './observeOverviewCanvas';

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
  /** Supplies the worker canvas or a stable main-thread snapshot sized to the live faces' backing pixels. */
  observeSource: (
    canvas: HTMLCanvasElement,
    receive: (frame: HTMLCanvasElement) => void,
    sampleSize: () => { width: number; height: number }
  ) => { stop: () => void; resize?: () => void };
  recipes?: readonly FaceRecipe[];
}) {
  let layouts: ReadonlyMap<HTMLElement, FaceLayout> = new Map();
  let presentation: ReturnType<typeof createPresentation> | undefined;

  // Reserve a child scope for resources mounted later by the mode effect.
  const owner = createRoot(() => getOwner());
  const enabled = createMemo(() => options.mode() !== 'dom');
  createEffect(
    enabled,
    (enabled) => {
      if (!enabled) {
        return;
      }

      return runWithOwner(owner, () => createRoot((dispose) => {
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
      }));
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
  let pendingDraw: { deadline: number; cancel: () => void } | undefined;
  let observation: ReturnType<typeof observeSource> | undefined;
  let source: HTMLCanvasElement | undefined;
  let sampleSource: HTMLCanvasElement | undefined;
  let sampleSize = { width: 0, height: 0 };
  let samplePending = false;
  let nextSample = 0;
  let retry = true;
  let stopped = false;
  if (signal.aborted) {
    destroy();
  } else {
    signal.addEventListener('abort', destroy, { once: true });
    document.addEventListener('visibilitychange', visibilityChanged);
  }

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

    stopSource();
    source = canvas;
    sampleSource = undefined;
    nextSample = 0;
    image.destroy();
    for (const target of targets.values()) {
      target.dirty ||= target.live;
    }

    observeCurrentSource();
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

    sampleSize = { width, height };
    if (width > 0) {
      observation?.resize?.();
      observeCurrentSource();
      requestSample();
    } else {
      stopSource();
      sampleSource = undefined;
      samplePending = false;
      nextSample = 0;
      image.destroy();
    }
  }

  function observeCurrentSource() {
    if (!observation && source && sampleSize.width > 0) {
      try {
        observation = observeSource(source, (frame) => {
          sampleSource = frame;
          requestSample();
        }, () => sampleSize);
      } catch (error) {
        reportError(error);
      }
    }
  }

  function stopSource() {
    const previous = observation;
    observation = undefined;
    previous?.stop();
  }

  function requestSample() {
    samplePending = !!sampleSource && sampleSize.width > 0;
    retry = true;
    schedule();
  }

  function visibilityChanged() {
    if (document.hidden) {
      cancelDraw();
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
      cancelDraw();
      return;
    }

    const now = performance.now();
    const deadline = Math.max(now + retryDelay, dirty ? now : nextSample);
    if (pendingDraw && pendingDraw.deadline <= deadline) {
      return;
    }

    cancelDraw();
    pendingDraw = { deadline, cancel: makeTimer(draw, Math.ceil(deadline - now), setTimeout) };
  }

  function cancelDraw() {
    const pending = pendingDraw;
    pendingDraw = undefined;
    pending?.cancel();
  }

  function draw() {
    pendingDraw = undefined;
    if (stopped || document.hidden) {
      return;
    }

    try {
      const now = performance.now();
      if (samplePending && sampleSource && now >= nextSample) {
        image.copy(sampleSource, sampleSource === source ? sampleSize : undefined);
        nextSample = now + overviewInterval;
        samplePending = false;
        for (const target of targets.values()) {
          target.dirty ||= target.live;
        }
      }

      render();
      retry = true;
      schedule();
    } catch (error) {
      reportError(error);
      if (retry) {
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
    if (stopped) {
      return;
    }

    stopped = true;
    signal.removeEventListener('abort', destroy);
    document.removeEventListener('visibilitychange', visibilityChanged);
    cancelDraw();
    stopSource();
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

  function copy(frame: HTMLCanvasElement, workerSize?: { width: number; height: number }) {
    if ((workerSize && !frame.isConnected) || !frame.width || !frame.height) {
      destroy();
      return;
    }

    const width = Math.min(workerSize?.width ?? frame.width, frame.width);
    const height = Math.min(workerSize?.height ?? frame.height, frame.height);
    let sample = frame;
    if (workerSize) {
      // Downsample at upload time because the worker placeholder keeps its published pixels.
      snapshot ??= document.createElement('canvas');
      context ??= snapshot.getContext('2d');
      if (!context) {
        return;
      }

      if (snapshot.width !== width || snapshot.height !== height) {
        snapshot.width = width;
        snapshot.height = height;
      }

      context.globalCompositeOperation = 'copy';
      context.drawImage(frame, 0, 0, width, height);
      sample = snapshot;
    }

    const size = { width, height };
    if (texture?.width !== width || texture.height !== height) {
      texture?.destroy();
      texture = view = undefined;
      texture = device.createTexture({
        size,
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT
      });
    }

    device.queue.copyExternalImageToTexture({ source: sample }, { texture, premultipliedAlpha: true }, size);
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

import { createGpuRoot, type GpuRoot } from '@app-game/solid-gpu/gpu';
import { createEffect, createMemo, createRoot, untrack, type Accessor } from 'solid-js';
import type { FaceMode } from '../developer/createDeveloperSettings';
import type { Face, FaceRecipe } from './defineFaceRecipe';
import { faceRecipes } from './faceRecipes';

/** The faces sharing a canvas and a key that changes when their geometry or recipe inputs change. */
export type FaceLayout = {
  width: number;
  height: number;
  faces: Face[];
  signature: string;
};

/** Owns the UI-only GPU device and canvases. After device loss, the latest layout is replayed on the new root. */
export function createFaceHost(options: {
  mode: Accessor<FaceMode>;
  source: Accessor<HTMLCanvasElement | undefined>;
  recipes?: readonly FaceRecipe[];
}) {
  let layout: { targets: ReadonlyMap<HTMLElement, FaceLayout>; overlay: boolean } = {
    targets: new Map(), overlay: false
  };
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
        createEffect(state, (ready) => {
          if (ready.status === 'error') {
            console.warn('GPU faces are unavailable.', ready.error.message);
          }

          if (ready.status !== 'ready') {
            return;
          }

          const current = createPresentation(ready.gpu, options.source, options.recipes ?? faceRecipes);
          presentation = current;
          current.update(layout.targets, layout.overlay);
          return () => {
            presentation = undefined;
            current.destroy();
          };
        });
        return dispose;
      });
    }
  );

  return {
    /** Reconciles presentation canvases after the board has measured its anchors. */
    update(targets: ReadonlyMap<HTMLElement, FaceLayout>, overlay: boolean) {
      layout = { targets, overlay };
      presentation?.update(targets, overlay);
    }
  };
}

function createPresentation(gpu: GpuRoot, source: Accessor<HTMLCanvasElement | undefined>, recipes: readonly FaceRecipe[]) {
  const { root, device, signal } = gpu;
  const format = navigator.gpu.getPreferredCanvasFormat();
  const prepared = new Map<string, ReturnType<FaceRecipe['prepare']>>();
  const targets = new Map<HTMLElement, Target>();
  const image = createOverviewImage(device);
  let frame: number | undefined;
  let nextSample = 0;
  let overlay = false;
  signal.addEventListener('abort', destroy, { once: true });

  return { update, destroy };

  function update(layouts: ReadonlyMap<HTMLElement, FaceLayout>, nextOverlay: boolean) {
    if (signal.aborted) {
      return;
    }

    for (const [host, target] of targets) {
      if (overlay !== nextOverlay || !fits(layouts.get(host), device.limits.maxTextureDimension2D)) {
        releaseCanvas(target);
        targets.delete(host);
      }
    }

    overlay = nextOverlay;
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

      const target = previous ?? attachCanvas(host, overlay, device, format);
      if (!target) {
        continue;
      }

      if (target.canvas.width !== layout.width) {
        target.canvas.width = layout.width;
      }

      if (target.canvas.height !== layout.height) {
        target.canvas.height = layout.height;
      }

      target.signature = layout.signature;
      target.faces = layout.faces.flatMap(bindFace);
      target.live = target.faces.some((face) => face.live);
      target.dirty = true;
      targets.set(host, target);
    }

    draw(performance.now());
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

  function draw(time: number) {
    if (signal.aborted) {
      return;
    }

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

    const live = width > 0;
    const sampled = live && time >= nextSample;
    if (sampled) {
      image.copy(untrack(source), width, height);
      nextSample = time + overviewInterval;
    }

    let encoder: GPUCommandEncoder | undefined;
    for (const target of targets.values()) {
      if (!target.dirty && !(sampled && target.live)) {
        continue;
      }

      encoder ??= device.createCommandEncoder();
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
          return false;
        }
      });

      pass.end();
      target.live = target.faces.some((face) => face.live);
      target.dirty = false;
    }

    if (encoder) {
      device.queue.submit([encoder.finish()]);
    }

    if (live && frame === undefined) {
      frame = requestAnimationFrame((time) => {
        frame = undefined;
        draw(time);
      });
    } else if (!live) {
      stopSampling();
    }
  }

  function stopSampling() {
    if (frame !== undefined) {
      cancelAnimationFrame(frame);
      frame = undefined;
    }

    image.destroy();
    nextSample = 0;
  }

  function destroy() {
    signal.removeEventListener('abort', destroy);
    stopSampling();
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
    ? 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483646'
    : 'display:block;width:100%;height:100%;pointer-events:none';
  context.configure({ device, format, alphaMode: 'premultiplied' });
  host.append(canvas);
  return { canvas, context, signature: '', faces: [], dirty: false, live: false };
}

function releaseCanvas({ canvas, context }: Target) {
  context.unconfigure();
  canvas.remove();
}

function fits(layout: FaceLayout | undefined, limit: number): layout is FaceLayout {
  return !!layout && layout.width > 0 && layout.height > 0 && layout.width <= limit && layout.height <= limit;
}

/** Owns a copy of the displayed canvas on the face device, including worker presentations published to the DOM. */
function createOverviewImage(device: GPUDevice) {
  let snapshot: HTMLCanvasElement | undefined;
  let context: CanvasRenderingContext2D | null | undefined;
  let texture: GPUTexture | undefined;
  let view: GPUTextureView | undefined;
  return { copy, view: () => view, destroy };

  function copy(canvas: HTMLCanvasElement | undefined, faceWidth: number, faceHeight: number) {
    if (!canvas?.isConnected || !canvas.width || !canvas.height) {
      destroy();
      return;
    }

    // The 2D snapshot reads the browser's latest presentation, including an OffscreenCanvas placeholder, and
    // bridges GPU devices at the overview's backing resolution. Direct WebGPU canvas copies can fail across devices.
    snapshot ??= document.createElement('canvas');
    context ??= snapshot.getContext('2d');
    if (!context) {
      return;
    }

    const width = Math.min(faceWidth, canvas.width);
    const height = Math.min(faceHeight, canvas.height);
    const size = { width, height };
    if (texture?.width !== width || texture.height !== height) {
      texture?.destroy();
      view = undefined;
      snapshot.width = width;
      snapshot.height = height;
      texture = device.createTexture({
        size,
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT
      });
    }

    try {
      context.clearRect(0, 0, width, height);
      context.drawImage(canvas, 0, 0, width, height);
      device.queue.copyExternalImageToTexture({ source: snapshot }, { texture, premultipliedAlpha: true }, size);
      view ??= texture.createView();
    } catch {
      // A resized or remounted drawing canvas may have no current image yet. Try again on the next sample.
      view = undefined;
    }
  }

  function destroy() {
    texture?.destroy();
    texture = view = context = snapshot = undefined;
  }
}

/** Limit cross-device copies to 15 per second, only while at least one overview is visible. */
const overviewInterval = 1000 / 15;

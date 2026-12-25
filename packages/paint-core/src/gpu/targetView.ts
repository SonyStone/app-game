import {
  d,
  type SampledFlag,
  type TgpuBindGroup,
  type TgpuBuffer,
  type TgpuRoot,
  type TgpuTexture as TgpuTextureOf,
  type UniformFlag
} from 'typegpu';
import { BlendSettings, blendLayout, type createDissolveNoise } from '@app-game/paint-gpu/layerBlend';
import type { Camera, ViewSize } from '../camera';
import type { PaintBounds } from './paintBounds';
import { createTransientPool } from './renderGraph';
import { createStackMemory } from './stackMemory';
import type { createSelectionOverlay } from './selectionOverlay';
import * as shader from './shaders';
import { createViewDamage } from './viewDamage';
import { createViewFallback } from './viewFallback';
import type { createVirtualTexture } from './virtualTexture';

/**
 * Canvas targets attached to one renderer. Targets share tile caches, pipelines and the device; each keeps its own
 * composed viewport, cold-loading fallback, damage, virtual-texture page demand and selection overlay.
 * Drawing is serialized by the document runtime.
 */
export function createTargetViews(
  root: TgpuRoot,
  format: GPUTextureFormat,
  deps: {
    virtual: ReturnType<typeof createVirtualTexture> | undefined;
    selection: ReturnType<typeof createSelectionOverlay>;
    /** Builds the error thrown when a canvas cannot provide a WebGPU context. */
    contextError: () => Error;
  }
) {
  const targets = new Map<OffscreenCanvas | HTMLCanvasElement, TargetView>();

  return {
    /** Returns the canvas's target, configuring its context on first use unless an already configured `context`
     * is adopted. The target owns that context from then on and unconfigures it on release.
     */
    attach(canvas: OffscreenCanvas | HTMLCanvasElement, context?: GPUCanvasContext) {
      let target = targets.get(canvas);
      if (!target) {
        target = createTargetView(root, format, canvas, deps, context);
        targets.set(canvas, target);
      }

      return target;
    },

    get: (canvas: OffscreenCanvas | HTMLCanvasElement) => targets.get(canvas),
    all: () => targets.values(),

    /** Damages a tile-local write rectangle, or the whole tile when omitted, on every target. */
    mark(key: string, bounds?: PaintBounds) {
      for (const target of targets.values()) {
        target.damage.mark(key, bounds);
      }
    },

    /** Forces a full rebuild of every target, keeping cached tiles. */
    invalidate() {
      for (const target of targets.values()) {
        target.damage.invalidate();
      }
    },

    /** Forces a full rebuild of every target after a change of how layers composite, which leaves their pixels. */
    recompose() {
      for (const target of targets.values()) {
        target.damage.recompose();
      }
    },

    /** Detaches a target after any in-flight render. The caller owns its canvas element. */
    release(canvas: OffscreenCanvas | HTMLCanvasElement) {
      targets.get(canvas)?.release();
      targets.delete(canvas);
    },

    /** Viewport, fallback and estimated swap-chain bytes across targets; selection bytes are counted by the overlay. */
    bytes() {
      let sum = 0;
      for (const target of targets.values()) {
        sum += target.bytes();
      }

      return sum;
    },

    destroy() {
      for (const target of targets.values()) {
        target.release();
      }

      targets.clear();
    }
  };
}

/** The renderer's attached canvas targets. */
export type TargetViews = ReturnType<typeof createTargetViews>;

/** One canvas target's presentation state. */
export type TargetView = ReturnType<typeof createTargetView>;

function createTargetView(
  root: TgpuRoot,
  format: GPUTextureFormat,
  canvas: OffscreenCanvas | HTMLCanvasElement,
  deps: Parameters<typeof createTargetViews>[2],
  configured?: GPUCanvasContext
) {
  const context = configured ?? canvas.getContext('webgpu');
  if (!context) {
    throw deps.contextError();
  }

  if (!configured) {
    context.configure({ device: root.device, format, alphaMode: 'opaque' });
  }

  let pages: ReturnType<NonNullable<typeof deps.virtual>['view']> | undefined;
  let selection: ReturnType<typeof deps.selection.target> | undefined;

  return {
    canvas,
    context,
    /** Composed viewport textures at the current backing size; undefined until the first render. */
    view: undefined as ViewTextures | undefined,
    /** Reprojects the last complete view while pages load; only with virtual texturing. */
    fallback: deps.virtual ? createViewFallback(root) : undefined,
    /** Camera and size of the last presented frame whose pages were all resident. */
    complete: undefined as { camera: Camera; size: ViewSize } | undefined,
    /** Signature of the last presented camera and backing size. */
    presented: '',
    /** Presented signature whose brush preview stays on screen until its refreshed overview is resident. */
    hold: '',
    damage: createViewDamage(),
    /** Which layers the image kept in `view.below()` holds. */
    memory: createStackMemory(),

    /** This target's virtual-texture page demand, registered on first use. */
    pages() {
      if (deps.virtual) {
        pages ??= deps.virtual.view();
      }

      return pages;
    },

    /** This target's selection overlay state, allocated on first use. */
    selection() {
      return (selection ??= deps.selection.target());
    },

    /** Replaces the viewport textures for a new backing size, keeping a reprojection of the last complete view. */
    resize(width: number, height: number) {
      if (this.view && this.complete) {
        this.fallback?.capture(root.unwrap(this.view.composed), this.complete.camera, this.complete.size);
      }

      this.complete = undefined;
      this.view?.destroy();
      canvas.width = width;
      canvas.height = height;
      this.view = createViewTextures(root, width, height);
      this.memory.forget();
      this.presented = '';
      this.hold = '';
      return this.view;
    },

    /** Composition changed: the saved reprojection and any held preview no longer describe the document. */
    dropFallback() {
      this.complete = undefined;
      this.hold = '';
      this.fallback?.clear();
    },

    /** Keeps the presented brush preview until the committed overview is resident at the same camera. */
    holdPreview() {
      this.hold = this.presented;
    },

    /**
     * Viewport textures, the fallback, and an estimate of the browser-owned swap chain, which iPad Safari and other
     * mobile browsers count against the tab's memory limit as well.
     */
    bytes() {
      const pixels = this.view ? this.view.width * this.view.height : 0;
      // Pooled rgba16float composition textures, three rgba8unorm images and optional mask and overlay textures.
      const levels = (this.view?.compositionPool.size() ?? 0) + (this.view?.hasBelow() ? 1 : 0);
      const images = 3 + (this.view?.hasMask() ? 1 : 0) + (this.view?.hasOverlay() ? 1 : 0);
      return (this.fallback?.bytes() ?? 0) + pixels * (8 * levels + 4 * images + swapChainBytesPerPixel);
    },

    /** Releases every GPU resource of this target and unconfigures its context. */
    release() {
      this.view?.destroy();
      this.view = undefined;
      this.fallback?.destroy();
      pages?.release();
      pages = undefined;
      selection?.destroy();
      selection = undefined;
      context.unconfigure();
    }
  };
}

/**
 * The composition pool and persistent textures of one target. Layers and folders blend into pooled rgba16float
 * textures to avoid accumulating rounding errors. `layer` holds 8-bit tile pixels, `clip` holds the clipping base,
 * and `composed` retains the 8-bit result. The mask and overlay textures are allocated on first use.
 */
export type ViewTextures = ReturnType<typeof createViewTextures>;

/** A texture of a view, with the view it is rendered through and a number naming it in binding caches. */
export type ViewTexture = { texture: TgpuTexture; render: GPUTextureView; id: number };

type TgpuTexture = ReturnType<ReturnType<TgpuRoot['createTexture']>['$usage']>;

function createViewTextures(root: TgpuRoot, width: number, height: number) {
  const texture = <F extends 'rgba8unorm' | 'rgba16float'>(format: F) =>
    root.createTexture({ size: [width, height], format }).$usage('sampled', 'render');
  const layer = texture('rgba8unorm'),
    clip = texture('rgba8unorm'),
    composed = texture('rgba8unorm');
  const slots: {
    settings: TgpuBuffer<d.Vec4f> & UniformFlag;
    /** Settings of `blendFragment`, made for the first pass of the slot that needs them. */
    blend?: TgpuBuffer<typeof BlendSettings> & UniformFlag;
    bindings: Map<string, TgpuBindGroup>;
  }[] = [];
  let nextId = 0;
  const entry = (texture: TgpuTexture): ViewTexture => ({
    texture,
    render: root.unwrap(texture).createView(),
    id: nextId++
  });
  const entries = { layer: entry(layer), clip: entry(clip) };
  const compositionPool = createTransientPool(
    () => entry(texture(compositionFormat)),
    (image) => image.texture.destroy()
  );
  let mask: ViewTexture | undefined;
  let below: ViewTexture | undefined;
  let overlay: { image: ViewTexture; settings: TgpuBuffer<d.Vec4f> & UniformFlag; binding: TgpuBindGroup } | undefined;
  const resolves = new Map<number, TgpuBindGroup>();
  return {
    width,
    height,
    composed,
    layerRender: entries.layer.render,
    composedRender: root.unwrap(composed).createView(),
    /** The current layer and clipping base with their render views. */
    entries,
    /** Lends same-size composition textures to the frame graph. */
    compositionPool,
    /** The rgba8unorm texture a mask's coverage is drawn into before a masked pass reads it; made on first use. */
    mask(): ViewTexture {
      return (mask ??= entry(texture('rgba8unorm')));
    },
    /** Whether `mask` has made its texture. */
    hasMask: () => !!mask,
    /** The image of the layers below the one that changes from frame to frame (`createStackMemory`); made on first use. */
    below(): ViewTexture {
      return (below ??= entry(texture(compositionFormat)));
    },
    /** Whether `below` has made its texture. */
    hasBelow: () => !!below,
    /** Frees the texture of `below`. Commands that read it must be submitted. */
    dropBelow() {
      below?.texture.destroy();
      below = undefined;
    },
    /**
     * The red overlay's own texture, made on first use: the overlaid mask's coverage over the whole view, kept between
     * frames like `composed` and updated in damaged regions, with its binding and settings for `rubylithFragment`.
     */
    overlay() {
      if (!overlay) {
        const image = entry(texture('rgba8unorm'));
        const settings = root.createBuffer(d.vec4f).$usage('uniform');
        overlay = {
          image,
          settings,
          binding: root.createBindGroup(shader.rubylithLayout, { mask: image.texture, settings })
        };
      }

      return overlay;
    },
    /** Whether `overlay` has made its texture. */
    hasOverlay: () => !!overlay,
    /**
     * The `slot`-th settings buffer bound for a masked pass: `maskedCompositeFragment` reading `base`, `source`, `clip`
     * and `mask`, `maskedFadeFragment` reading `base`, `source` and `mask`, or `maskApplyFragment` reading `source` and
     * `mask`. Bindings are cached by slot, pass and textures.
     */
    bindMasked(
      slot: number,
      pass: 'composite' | 'fade' | 'apply',
      textures: { base?: ViewTexture; source: ViewTexture; clip?: ViewTexture; mask: ViewTexture }
    ) {
      const target = compositeSlot(slot);
      const { base, source, clip, mask } = textures;
      const key = `masked-${pass}|${base?.id}|${source.id}|${clip?.id}|${mask.id}`;
      let binding = target.bindings.get(key);
      if (!binding) {
        binding =
          pass === 'composite'
            ? root.createBindGroup(shader.maskedCompositeLayout, {
                base: base!.texture,
                layer: source.texture,
                clip: clip!.texture,
                mask: mask.texture,
                settings: target.settings
              })
            : pass === 'fade'
              ? root.createBindGroup(shader.maskedFadeLayout, {
                  base: base!.texture,
                  layer: source.texture,
                  mask: mask.texture,
                  settings: target.settings
                })
              : root.createBindGroup(shader.maskApplyLayout, {
                  layer: source.texture,
                  mask: mask.texture,
                  settings: target.settings
                });
        target.bindings.set(key, binding);
      }

      return { settings: target.settings, binding };
    },
    /**
     * The `slot`-th settings buffer bound for `blendFragment` with its textures and Dissolve's `noise`. Without a mask
     * pass any texture for it. Bindings are cached by slot and textures.
     */
    bindBlend(
      slot: number,
      textures: {
        base: ViewTexture;
        source: ViewTexture;
        clip: ViewTexture;
        mask: ViewTexture;
        /** An adjustment's colors, with a number naming the texture. */
        table: { texture: TgpuTextureOf<{ size: [number, number]; format: 'rgba8unorm' }> & SampledFlag; id: number };
      },
      noise: ReturnType<typeof createDissolveNoise>
    ) {
      const target = compositeSlot(slot);
      const settings = (target.blend ??= root.createBuffer(BlendSettings).$usage('uniform'));
      const { base, source, clip, mask, table } = textures;
      const key = `blend|${base.id}|${source.id}|${clip.id}|${mask.id}|${table.id}`;
      let binding = target.bindings.get(key);
      if (!binding) {
        binding = root.createBindGroup(blendLayout, {
          base: base.texture,
          layer: source.texture,
          clip: clip.texture,
          mask: mask.texture,
          table: table.texture,
          settings,
          noise
        });
        target.bindings.set(key, binding);
      }

      return { settings, binding };
    },
    /**
     * The `slot`-th settings buffer bound with `base`, `layer` and `clip` for `compositeFragment`, or with `base` and
     * `layer` for `fadeFragment` (`fade`). Bindings are cached by slot and textures.
     */
    bindComposite(slot: number, base: ViewTexture, source: ViewTexture, mask: ViewTexture, fade = false) {
      const target = compositeSlot(slot);
      const key = `${fade ? 'fade' : 'composite'}|${base.id}|${source.id}|${mask.id}`;
      let binding = target.bindings.get(key);
      if (!binding) {
        binding = fade
          ? root.createBindGroup(shader.fadeLayout, {
              base: base.texture,
              layer: source.texture,
              settings: target.settings
            })
          : root.createBindGroup(shader.compositeLayout, {
              base: base.texture,
              layer: source.texture,
              clip: mask.texture,
              settings: target.settings
            });
        target.bindings.set(key, binding);
      }

      return { settings: target.settings, binding };
    },
    /** The resolve pass's binding for the composition texture `image`, which holds the final result. */
    resolveOf(image: ViewTexture) {
      let binding = resolves.get(image.id);
      if (!binding) {
        binding = root.createBindGroup(shader.presentLayout, { image: image.texture });
        resolves.set(image.id, binding);
      }

      return binding;
    },
    present: root.createBindGroup(shader.presentLayout, { image: composed }),
    destroy() {
      compositionPool.destroy();
      layer.destroy();
      clip.destroy();
      composed.destroy();
      mask?.texture.destroy();
      below?.texture.destroy();
      overlay?.image.texture.destroy();
      overlay?.settings.destroy();

      for (const slot of slots) {
        slot.settings.destroy();
        slot.blend?.destroy();
      }
    }
  };

  /** Gives each encoded pass its own settings buffer and caches its texture bindings across frames. */
  function compositeSlot(slot: number) {
    return (slots[slot] ??= {
      settings: root.createBuffer(d.vec4f).$usage('uniform'),
      bindings: new Map<string, TgpuBindGroup>()
    });
  }
}

/** Format of the textures layers are blended into. */
export const compositionFormat = 'rgba16float';

/** Up to three 4-byte canvas buffers in flight, allocated by the browser rather than by the renderer. */
const swapChainBytesPerPixel = 4 * 3;

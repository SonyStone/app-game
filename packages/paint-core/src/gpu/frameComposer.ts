import { commandBatch } from '@app-game/paint-gpu/commandBatch';
import { d, type TgpuRoot } from 'typegpu';
import { screenToWorld, type Camera, type ViewSize } from '../camera';
import type { ColorTable } from '../colorTable';
import type { EffectCoat } from '../layerEffects';
import type { LayerMask } from '../layerMask';
import { isFlatStack, shownMask, type ShownLayer } from '../layerTree';
import { paintDebugEnabled } from '../paintDebugEnabled';
import { frameComposerPasses, type FrameResource } from './frameComposerPasses';
import { createFrameLayerDraw } from './frameLayerDraw';
import { createFrameLayerStack, type PixelPlacement } from './frameLayerStack';
import { createGpuTimer, type PassTiming } from './gpuTiming';
import { createPixelGrid } from './pixelGrid';
import {
  createRenderGraph, createRenderGraphDiagnostics, type GraphPass, type RenderClip, type RenderGraphPass,
  type RenderGraphSnapshot
} from './renderGraph';
import * as shader from './shaders';
import type { TargetView, ViewTexture, ViewTextures } from './targetView';
import { clearAttachment } from './tileTextures';
import type { DamagePlan } from './viewDamage';
import type { createVirtualTexture } from './virtualTexture';

type LayerDrawDependencies = Parameters<typeof createFrameLayerDraw>[1];
type FrameComposerOptions = Parameters<typeof createFrameLayerDraw>[2] & {
  onPresent?: (canvas: TargetView['canvas']) => void;
  shouldNotifyPresent?: (canvas: TargetView['canvas']) => boolean;
};

/** Selects the canvas to profile and observes timing updates, including asynchronous GPU results. */
type TimingSubscription = {
  target: () => TargetView['canvas'] | undefined;
  onSample: () => void;
  /** Observes the most recently presented frame and the latest resolved GPU sample. */
  onGraph?: (snapshot: RenderGraphSnapshot) => void;
};

/** View inputs and graph outputs for one command batch. */
type FrameState = {
  target: TargetView;
  layers: ShownLayer[];
  frame: ReturnType<typeof commandBatch>;
  view: ViewTextures;
  plan: DamagePlan;
  pages: ReturnType<TargetView['pages']>;
  camera: Camera;
  size: ViewSize;
  scale: number;
  exact: boolean;
  cameraSignature: string;
  overlay: { mask: LayerMask; strength: number } | undefined;
  capture?: (texture: GPUTexture, encoder: GPUCommandEncoder) => void;
  /** A plain layer can resolve directly. Only an actual blend needs floating-point scratch images. */
  composition?:
    | { layer: ShownLayer; image: ViewTexture }
    | { pool: ReturnType<ViewTextures['compositionPool']['open']>; image: ViewTexture };
  swapchain?: GPUTexture;
  /** Callback for a presented canvas after all commands submit. */
  notifyPresent?: boolean;
  started: number;
  refinementUploads: number;
  refining: boolean;
  held: boolean;
  /** Whether fallback reprojection should follow a partial resolve. Snapshotted alongside `held`. */
  reproject: boolean;
};

/**
 * Composes changed regions from streamed pages, resident tiles, live stroke output and floating pixels.
 * Keeps composed pixels across frames and presents them with the current editor overlays.
 */
export function createFrameComposer(
  root: TgpuRoot,
  format: GPUTextureFormat,
  deps: LayerDrawDependencies & {
    virtual: ReturnType<typeof createVirtualTexture> | undefined;
    /** Whether the selection outline animates; read at presentation. */
    animateSelection: () => boolean;
    /** Whether the pixel grid shows over presented frames, from `pixelGridZoom`. */
    pixelGrid: () => boolean;
    /** Whether layers blend in linear light. See the composite shader's `settings.w`. */
    linearBlending: () => boolean;
    /** The mask shown as a red overlay and its strength, 0–1. Read every frame. */
    overlay: () => { mask: LayerMask; strength: number } | undefined;
  },
  options: FrameComposerOptions
) {
  const device = root.device;
  const { stroke } = deps;
  const stats = {
    viewportUpdate: { full: false, pixels: 0 },
    previewTileDraws: 0,
    sourceTileDraws: 0,
    /** Deepest nesting of folder levels the latest frame composited; 0 for a flat stack. */
    folderLevels: 0,
    /** Further composition textures the latest frame used, each a full view in rgba16float. */
    scratchTextures: 0,
    /** Lowest layers the latest frame took from the image an earlier one kept of them. */
    reusedLayers: 0,
    passTimings: undefined as PassTiming[] | undefined
  };
  const grid = createPixelGrid(root, format);
  const layerSources = createFrameLayerDraw(root, deps, options, stats);
  const stack = createFrameLayerStack(root, stats);
  const pipelines = {
    resolve: root.createRenderPipeline({
      vertex: shader.fullscreenVertex,
      fragment: shader.resolveFragment,
      targets: { format: 'rgba8unorm' }
    }),
    present: root.createRenderPipeline({
      vertex: shader.fullscreenVertex,
      fragment: shader.presentFragment,
      targets: { format }
    }),
    rubylith: root.createRenderPipeline({
      vertex: shader.fullscreenVertex,
      fragment: shader.rubylithFragment,
      targets: {
        format,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
        }
      }
    })
  };

  if (options.interactive) {
    root.unwrap(pipelines.present);
  }

  type Pass = (typeof frameComposerPasses)[number];
  type PassRun = GraphPass<FrameState, FrameResource>['run'];
  type PassCondition = Extract<Pass, { condition: string }>['condition'];
  const conditions: Record<PassCondition, (state: FrameState) => boolean> = {
    // Keep the previous preview on screen while the changed overview loads at the same camera.
    'preview-not-held': (state) => !state.held,
    'has-present-callback': ({ target }) =>
      !!options.onPresent && (options.shouldNotifyPresent?.(target.canvas) ?? true),
    'has-virtual-page-refinements': () => !!deps.virtual?.hasRefinements()
  };
  const runPass: Record<Pass['name'], PassRun> = {
    'clear-composition': ({ frame, composition, plan }, clip) => {
      if (composition && 'pool' in composition) {
        stack.clear(frame, composition.image, clip, plan.full);
      }
    },
    'compose-layers': compose,
    'resolve-viewport': resolve,
    'present-viewport': present,
    'schedule-present-callback'(state) {
      // Canvas observers can read the submitted swapchain synchronously.
      state.notifyPresent = true;
    },
    'upload-virtual-pages'(state) {
      // Queue writes must follow all draws that could sample the old atlas slots.
      state.frame.flush();
      state.refinementUploads = deps.virtual!.uploadRefinements(refinementAllowance(state));
    },
    'copy-presented-pixels': ({ frame, swapchain, capture }) => capture!(swapchain!, frame.encoder())
  };
  const graph = createRenderGraph<FrameState, FrameResource>(
    {
      stackTextures: {
        lifetime: 'transient',
        acquire(state) {
          const [layer] = state.layers;
          if (state.layers.length === 1 && layer?.visible && layer.opacity === 1 && (layer.fill ?? 1) === 1 && layer.blend === 'normal' &&
              isFlatStack(state.layers) && !shownMask(layer)) {
            state.composition = { layer, image: state.view.entries.layer };
            return () => {
              state.composition = undefined;
            };
          }

          const pool = state.view.compositionPool.open();
          state.composition = { pool, image: pool.take() };
          return () => {
            pool.close();
            state.composition = undefined;
          };
        }
      },
      blendedStack: { lifetime: 'transient' },
      composed: { lifetime: 'persistent', valid: ({ plan }) => !plan.region },
      swapchain: { lifetime: 'transient' },
      refinement: { lifetime: 'transient' },
      notification: { lifetime: 'transient' },
      capture: { lifetime: 'transient' }
    },
    frameComposerPasses
      .filter((pass) => paintDebugEnabled || !('debugOnly' in pass && pass.debugOnly))
      .map((pass) => ({
        ...pass,
        when: 'condition' in pass ? conditions[pass.condition] : undefined,
        run: runPass[pass.name]
      }))
  );
  const outputs: FrameResource[] = ['notification', 'refinement'];
  const damaged = graph.plan(outputs, true);
  const cached = graph.plan(outputs, false);
  const damagedCapture = paintDebugEnabled ? graph.plan([...outputs, 'capture'], true) : undefined;
  const cachedCapture = paintDebugEnabled ? graph.plan([...outputs, 'capture'], false) : undefined;
  let timing: {
    subscription: TimingSubscription;
    timer: ReturnType<typeof createGpuTimer>;
    graph?: ReturnType<typeof createRenderGraphDiagnostics>;
  } | undefined;
  let graphFrame = 0;

  return {
    /** Draw counters, damage and the latest available timings for the subscribed target. */
    stats: () => stats,

    /** Enables profiling on one target, or disables it and releases the timestamp resources. */
    setPassTiming,

    /** Releases profiling resources owned by this composer. */
    destroy() {
      setPassTiming();
      stack.destroy();
    },

    render
  };

  /** Rebuilds changed screen regions and presents unless a completed stroke is holding its preview. */
  async function render(
    target: TargetView,
    layers: ShownLayer[],
    camera: Camera,
    size: ViewSize,
    dpr: number,
    exact: boolean,
    capture?: FrameState['capture']
  ) {
    const start = performance.now();
    const scale = renderScale(size, dpr, device.limits.maxTextureDimension2D);
    const width = Math.max(1, Math.round(size.width * scale));
    const height = Math.max(1, Math.round(size.height * scale));
    const view =
      target.view && target.view.width === width && target.view.height === height
        ? target.view
        : target.resize(width, height);
    const pages = target.pages();
    const cameraSignature = viewSignature(camera, size, width, height);
    // An exact render, for an export or a capture, never shows the overlay.
    const overlay = exact ? undefined : deps.overlay();
    const signature = `${exact}|${deps.virtual?.uploadedBytes() ?? ''}|${cameraSignature}|${compositionSignature(layers)}${overlay ? `|overlay${maskSignature(overlay.mask)}` : ''}`;
    const plan = target.damage.plan(signature, camera, size, { width, height });
    const { region } = plan;
    stats.previewTileDraws = 0;
    stats.sourceTileDraws = 0;
    stats.folderLevels = 0;
    stats.scratchTextures = 0;
    stats.reusedLayers = 0;
    stats.viewportUpdate = { full: plan.full, pixels: region ? region.width * region.height : 0 };

    // Resource recycling and helpers that submit their own work can flush this shared batch early.
    const frame = commandBatch(device);
    const execution = region ? (capture && damagedCapture) || damaged : (capture && cachedCapture) || cached;
    const activeTiming = timing?.subscription.target() === target.canvas ? timing : undefined;
    const graph = activeTiming?.graph;
    const passes = graph ? [] as RenderGraphPass[] : undefined;
    let resolveGraph: ((sample: PassTiming[]) => void) | undefined;
    let cpuTimings: PassTiming[] | undefined;
    const profile = activeTiming?.timer.begin(frame, graph ? (sample) => resolveGraph?.(sample) : undefined);
    const state: FrameState = {
      target,
      layers,
      frame,
      view,
      plan,
      pages,
      camera,
      size,
      scale,
      exact,
      cameraSignature,
      overlay,
      capture,
      started: start,
      refinementUploads: 0,
      refining: false,
      held: false,
      reproject: false
    };

    const endFrame = deps.virtual?.beginFrame();
    try {
      await execution.run(state, { x: 0, y: 0, width, height }, region, {
        profiler: profile,
        onPass: passes && (({ name, inputs, outputs }) => { passes.push({ name, inputs, outputs }); })
      });
    } finally {
      try {
        cpuTimings = profile?.finish();
      } finally {
        // Mip passes already advanced tile state. Submit them even when the frame stops early or fails.
        try {
          frame.flush();
        } finally {
          endFrame?.(refinementAllowance(state));
        }
      }
    }

    if (state.swapchain) {
      target.damage.presented(plan);
      if (state.notifyPresent) {
        options.onPresent?.(target.canvas);
      }
      if (graph && timing === activeTiming && passes && cpuTimings) {
        resolveGraph = graph.present(++graphFrame, passes, cpuTimings);
      }
    }
  }

  function setPassTiming(subscription?: TimingSubscription) {
    timing?.timer.destroy();
    timing = undefined;
    stats.passTimings = undefined;
    if (subscription) {
      const timer = createGpuTimer(device, damagedCapture?.passCount ?? damaged.passCount, (sample) => {
        stats.passTimings = sample;
        subscription.onSample();
      });
      const graph = subscription.onGraph &&
        createRenderGraphDiagnostics(device.features.has('timestamp-query'), subscription.onGraph);
      timing = { subscription, timer, graph };
    }
  }

  async function compose(state: FrameState, region: RenderClip) {
    const { target, frame, view, layers, pages, camera, size, scale, exact, overlay, cameraSignature } = state;
    const stream = !!deps.virtual?.streams(layers);
    const composition = state.composition!;
    pages?.begin(layers, camera, size, scale);
    const sources = layerSources(frame, view, region, camera, size, scale, exact, pages, stream);
    if ('layer' in composition) {
      // No visible tiles means the damaged area was erased. Never resolve stale layer scratch.
      if (!(await sources.drawLayer(composition.layer))) {
        clearAttachment(frame.encoder(), composition.image.render);
      }
    } else {
      const { pool, image } = composition;
      const linear = deps.linearBlending() ? 1 : 0;
      const memory = stackMemory(state, linear);
      try {
        composition.image = await stack.compose(
          { frame, view, pool, region, sources, linear, placement: pixelPlacement(camera, size, scale) },
          image,
          layers,
          memory
        );
      } catch (error) {
        // The image to keep may be missing or unfinished.
        target.memory.forget();
        throw error;
      }
    }

    if (overlay) {
      // Keep a separate copy of the mask so a cached frame can still show its overlay.
      stack.copyRegion(frame, await sources.drawMask(overlay.mask), view.overlay().image, region);
    }

    pages?.end();
    state.refining = !exact && !!pages?.debug().some((page) => !page.resident || page.fallback);
    state.reproject = state.refining && !deps.stroke.current;
    state.held = state.reproject && target.hold === cameraSignature;
  }

  /**
   * The part of a whole view that an earlier frame already composited, and the part to keep for the next ones. A frame
   * that changes a part of the view, or shows pixels still in the hand, composites everything.
   */
  function stackMemory({ target, view, layers, plan, exact, cameraSignature }: FrameState, linear: number) {
    if (!plan.full || exact || stroke.current || deps.floating.layerId() !== undefined) {
      return undefined;
    }

    // Besides pixels changing, a page may come in.
    const context = `${plan.content}|${deps.virtual?.uploadedBytes() ?? ''}|${linear}|${cameraSignature}`;
    const memory = target.memory.plan(context, layers.map(layerSignature), layers);
    stats.reusedLayers = memory.from;
    if (!target.memory.active) {
      view.dropBelow();
    }

    return memory;
  }

  function resolve(state: FrameState, region: RenderClip) {
    const { target, frame, view, camera, size, cameraSignature, refining, reproject } = state;
    if (reproject && target.complete) {
      // Capture the previous composed image before resolving the new region over it.
      target.fallback?.capture(root.unwrap(view.composed), target.complete.camera, target.complete.size);
      target.complete = undefined;
    }

    target.hold = '';
    target.presented = cameraSignature;
    const pass = frame.encoder().beginRenderPass({
      colorAttachments: [{ view: view.composedRender, loadOp: 'load', storeOp: 'store' }]
    });
    pass.setScissorRect(region.x, region.y, region.width, region.height);
    pipelines.resolve.with(pass).with(view.resolveOf(state.composition!.image)).draw(3);
    pass.end();
    if (reproject) {
      // Reprojection submits its own pass, which must draw over the resolved region.
      frame.flush();
      target.fallback?.draw(root.unwrap(view.composed), camera, size);
    }

    if (!refining) {
      target.complete = { camera: { ...camera }, size: { ...size } };
      target.fallback?.clear();
    }
  }

  function present(state: FrameState, { width, height }: RenderClip) {
    const { target, frame, view, camera, size, exact, overlay } = state;
    // Both passes target the same swapchain texture. The cached artwork never contains the outline.
    const texture = target.context.getCurrentTexture();
    state.swapchain = texture;
    const swapchain = texture.createView();
    const encoder = frame.encoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: swapchain, loadOp: 'clear', storeOp: 'store' }]
    });
    pipelines.present.with(pass).with(view.present).draw(3);
    pass.end();
    if (overlay) {
      const { settings, binding } = view.overlay();
      settings.write(d.vec4f(0, overlay.strength, overlay.mask.inverted ? 1 : 0, 0));
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: swapchain, loadOp: 'load', storeOp: 'store' }]
      });
      pipelines.rubylith.with(pass).with(binding).draw(3);
      pass.end();
    }

    if (!exact) {
      if (deps.pixelGrid()) {
        grid.render(encoder, target, swapchain, camera, size, width, height);
      }

      target
        .selection()
        .render(
          swapchain,
          camera,
          size,
          width,
          height,
          deps.animateSelection() ? performance.now() / 1000 : 0,
          encoder
        );
    }
  }
}

/** Wall time since render began, including awaited composition, before refinement drops to one upload. */
const frameBackgroundBudgetMs = 8;

function refinementAllowance({ started, refinementUploads }: FrameState) {
  return performance.now() - started < frameBackgroundBudgetMs ? Infinity : Math.max(0, 1 - refinementUploads);
}

/** Shared target pixel budget for presentation and contact-time LOD selection. */
export function renderScale(size: ViewSize, dpr: number, maxDimension: number) {
  return Math.min(
    dpr,
    2,
    maxDimension / Math.max(size.width, size.height),
    Math.sqrt(8_388_608 / Math.max(1, size.width * size.height))
  );
}

/** Where the backing pixels of a view drawn at `scale` lie on the drawing. */
function pixelPlacement(camera: Camera, size: ViewSize, scale: number): PixelPlacement {
  const origin = screenToWorld({ x: 0, y: 0 }, camera, size);
  const x = screenToWorld({ x: 1 / scale, y: 0 }, camera, size);
  const y = screenToWorld({ x: 0, y: 1 / scale }, camera, size);
  return {
    origin,
    stepX: { x: x.x - origin.x, y: x.y - origin.y },
    stepY: { x: y.x - origin.x, y: y.y - origin.y }
  };
}

/** Identifies a presented camera and backing size without JSON-encoding objects every frame. */
function viewSignature(camera: Camera, size: ViewSize, width: number, height: number) {
  return `${camera.x},${camera.y},${camera.zoom},${camera.angle},${camera.mirrored},${size.width},${size.height},${width},${height}`;
}

/**
 * Layer order and composite settings, clipping included; length-prefixed ids cannot collide with separators. Reads
 * the layers as they show (`createDocument`'s `layers`), so a change of folders damages the view exactly when it
 * changes what the canvas shows: wrapping layers in a visible folder changes nothing, hiding it changes the layers'
 * visibility, and a folder that composites on its own adds itself, its settings and the folders around it to each of
 * its layers, as a folder a layer is clipped to adds itself. A flat stack's signature is what it was before folders
 * could blend. An enabled mask adds its id, `outside` and inversion to its layer or folder; its tiles damage the view
 * as they change, as a layer's do.
 */
export function compositionSignature(layers: readonly ShownLayer[]) {
  return layers.map(layerSignature).join('');
}

/** What one layer, with the folders around it, adds to `compositionSignature`. */
function layerSignature(layer: ShownLayer) {
  const { id, visible, opacity, blend, clipping, group, clipGroup } = layer;
  let signature = `${id.length}:${id},${visible},${opacity},${blend}${fillSignature(layer)}${tableSignature(layer.adjustment)},${!!clipping}${maskSignature(shownMask(layer))}`;
  for (let folder = group; folder; folder = folder.parent) {
    signature += `/${folder.id.length}:${folder.id},${folder.visible},${folder.opacity},${folder.blend}${fillSignature(folder)},${folder.base}`;
    signature += maskSignature(folder.mask) + coatSignature(folder.coats) + (folder.clipping ? ',clipped' : '');
  }

  if (clipGroup) {
    signature += `^${clipGroup.id.length}:${clipGroup.id}`;
  }

  return `${signature};`;
}

/** What an adjustment adds to `compositionSignature`: a number of its table, which new settings replace. */
function tableSignature(table: ColorTable | undefined) {
  return table ? `~${objectNumber(table)}` : '';
}

/** What the effects of a group add to `compositionSignature`: new settings are new objects, as with a table. */
function coatSignature(coats: readonly EffectCoat[] | undefined) {
  return (coats ?? []).map(({ effect, coverage }) => `+${objectNumber(effect)}:${coverage.id}`).join('');
}

/** A number of its own for every object. */
function objectNumber(object: object) {
  let number = objectNumbers.get(object);
  if (number === undefined) {
    number = nextObjectNumber++;
    objectNumbers.set(object, number);
  }

  return number;
}

const objectNumbers = new WeakMap<object, number>();
let nextObjectNumber = 0;

/** What a Fill below full and `alphaFills` add to `compositionSignature`. */
function fillSignature({ fill = 1, alphaFills }: { fill?: number; alphaFills?: true }) {
  return `${fill < 1 ? `*${fill}` : ''}${alphaFills ? '*a' : ''}`;
}

/** What an enabled mask adds to `compositionSignature`; nothing without one, so a drawing without masks keeps its own. */
function maskSignature(mask: LayerMask | undefined) {
  return mask ? `#${mask.id.length}:${mask.id},${mask.outside},${mask.inverted}` : '';
}

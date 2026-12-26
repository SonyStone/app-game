import type { PreparedOverview } from '../virtualPages';
import { createTileResampler } from './resampleTiles';
import { paintDebugEnabled } from '../paintDebugEnabled';
import { createBrushSolverRegistry, type BrushMark, type BrushSolverFactory } from './brushSolver';
import { createBrushSolverHost } from './brushSolverHost';
import { defaultBrushSolvers } from './solvers/defaultBrushSolvers';
import { gpuError, type GpuError } from '@app-game/solid-gpu/errors';
import { makeGpuResources, type KeepGpuResource } from '@app-game/solid-gpu/gpu/resources';
import { tgpu } from 'typegpu';
import { TILE_SIZE, type Brush } from '../brush';
import type { Camera, Point, ViewSize } from '../camera';
import { maxPresentedReadbackBytes, presentedReadbackBytes, presentedReadbackFits, type PixelRect } from '../debugProtocol';
import type { Layer, LayerMask, TileChange } from '../document';
import type { HalfRounding } from '../layerStack';
import type { ShownLayer } from '../layerTree';
import { unpackTile } from '../tilePixels';
import { viewLod } from '../virtualPages';
import { createDisplayCache } from './displayCache';
import { createFloatingPixels, type FloatingPixels } from './floatingPixels';
import { createStrokeClip } from './strokeClip';
import { createFrameComposer, renderScale } from './frameComposer';
import { timingFeatures } from './gpuTiming';
import { detectHalfRounding } from './halfRounding';
import type { SelectionMask, SelectionPreview } from '../selectionMask';
import { createSelectionOverlay } from './selectionOverlay';
import { capturePaintBounds, clipPaintBounds } from './paintBounds';
import { paperColor } from './shaders';
import { createStrokeRaster } from './strokeRaster';
import { createStrokeData, createStrokeState } from './strokeState';
import { createTargetViews } from './targetView';
import { createTileMipmaps } from './tileMipmaps';
import type { PaintRendererOptions } from './renderer';
import { createTileResidency } from './tileResidency';
import { createMipmapEnsurer, tileCoordinates, tileId } from './tileTextures';
import { createVirtualTexture } from './virtualTexture';

/**
 * Builds a renderer that may take the reference paths of `comparisons`. Package-private module, reachable from no
 * package export: applications call `createPaintRenderer` (`./gpu/renderer`), GPU verifications
 * `createPaintRendererForVerification` (`./testing/gpu/rendererVerification`).
 */
export async function openPaintRenderer(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  onLost: (message: string, error: GpuError) => void,
  options: PaintRendererOptions,
  comparisons: RendererComparisons
) {
  const resources = makeGpuResources();
  try {
    return await assemblePaintRenderer(canvas, onLost, options, comparisons, resources);
  } catch (error) {
    resources.destroy();
    throw error;
  }
}

/**
 * Reference paths that GPU verifications compare against the production ones, for pixels or timing. Every switch is
 * on unless set to false; only `createPaintRendererForVerification` sets them.
 */
export type RendererComparisons = {
  /** Reuse transient sampling scratch; false keeps per-tile scratch. */
  sharedScratch?: boolean;
  /** Build only view-required mip levels; false builds full chains. */
  adaptiveMipmaps?: boolean;
  /** Draw nonresident committed tiles from the bounded display cache; false loads them as resident tiles. */
  displayCache?: boolean;
  /** Batch small sampled-brush masks; false keeps per-stamp passes. */
  batchSampledMasks?: boolean;
  /** Use fused Smudge coverage; false keeps the multipass reference. */
  directSmudge?: boolean;
  /** Cache and batch mipmap passes; false keeps TypeGPU's per-level helper. */
  batchedMipmaps?: boolean;
  /** Include visible tiles' mip updates in their display submission; false submits each chain. */
  batchViewMipmaps?: boolean;
  /** Generate only the mip levels Classic pickup reads; false builds all eight source levels. */
  adaptivePickupMipmaps?: boolean;
  /** Submit pickup, carry and deposit together for each Smudge dab; false keeps separate submissions. */
  batchSmudgePasses?: boolean;
  /** Share one submission across up to eight small-footprint Smudge dabs; false submits every dab. */
  batchSmudgeDabs?: boolean;
};

/** Builds the renderer, registering every allocation in `resources` so a failed build releases all of them. */
async function assemblePaintRenderer(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  onLost: (message: string, error: GpuError) => void,
  options: PaintRendererOptions,
  comparisons: RendererComparisons,
  resources: ReturnType<typeof makeGpuResources>
) {
  let disposed = false;
  resources.keep({
    destroy: () => {
      disposed = true;
    }
  });
  const paintBounds = capturePaintBounds(options.bounds);
  // Strokes stay within the paint bounds and the selection; `clip` exists by the time any stroke asks.
  const allowsTile = (key: string) =>
    (!paintBounds || !!clipPaintBounds(paintBounds, ...tileCoordinates(key))) && clip.allows(key);
  const device = await openDevice(options.device, resources.keep);
  watchDeviceFailures(device, () => disposed, onLost, resources.keep);
  const root = resources.keep(tgpu.initFromDevice({ device }));
  const clip = resources.keep(createStrokeClip(root));

  /**
   * Reads the presented image of `target` in backing pixels, the whole view by default, as opaque RGBA: the last
   * composed frame over the paper, without the selection outline. GPU readback works where reading the WebGPU canvas
   * itself fails once its frame has been presented. Render the target first.
   */
  async function readPresented(
    target: OffscreenCanvas | HTMLCanvasElement = canvas,
    region?: PixelRect
  ): Promise<{ width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> }> {
    const result = await readComposed(target, region);
    const { data } = result;
    const [red, green, blue] = paperColor.map((channel) => channel * 255);
    for (let pixel = 0; pixel < data.length; pixel += 4) {
      // Composed pixels are premultiplied; the presented frame adds the paper under their transparency.
      const cover = 1 - data[pixel + 3]! / 255;
      data[pixel] = data[pixel]! + red! * cover;
      data[pixel + 1] = data[pixel + 1]! + green! * cover;
      data[pixel + 2] = data[pixel + 2]! + blue! * cover;
      data[pixel + 3] = 255;
    }

    return result;
  }

  /**
   * Reads the composed image of `target` in backing pixels, the whole view by default: the last composed frame as
   * premultiplied RGBA, without paper and overlays. Render the target first.
   */
  async function readComposed(target: OffscreenCanvas | HTMLCanvasElement = canvas, region?: PixelRect) {
    const view = targets.get(target)?.view;
    if (!view) throw new Error('Render the canvas before reading its colors.');
    const encoder = device.createCommandEncoder();
    const readback = encodeReadback(root.unwrap(view.composed), encoder, region);
    try {
      device.queue.submit([encoder.finish()]);
      return await readback.read();
    } finally {
      readback.destroy();
    }
  }

  /** Encodes the copy while its source texture is available. Reads only after the encoder was submitted. */
  function encodeReadback(texture: GPUTexture, encoder: GPUCommandEncoder, rect?: PixelRect) {
    const { x, y, width, height } = rect ?? { x: 0, y: 0, width: texture.width, height: texture.height };
    if (x < 0 || y < 0 || x + width > texture.width || y + height > texture.height) {
      throw new Error(`Pixel rectangle is outside the ${texture.width}×${texture.height} presented frame.`);
    }

    const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    const buffer = width && height ? device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    }) : undefined;
    if (buffer) {
      try {
        encoder.copyTextureToBuffer({ texture, origin: [x, y] }, { buffer, bytesPerRow }, [width, height]);
      } catch (error) {
        buffer.destroy();
        throw error;
      }
    }

    return {
      async read() {
        const data = new Uint8ClampedArray(width * height * 4);
        if (buffer) {
          await buffer.mapAsync(GPUMapMode.READ);
          const mapped = new Uint8Array(buffer.getMappedRange());
          for (let row = 0; row < height; row++) {
            const offset = row * bytesPerRow;
            data.set(mapped.subarray(offset, offset + width * 4), row * width * 4);
          }
        }

        return { width, height, data };
      },
      destroy: () => buffer?.destroy()
    };
  }
  const format = navigator.gpu.getPreferredCanvasFormat();
  const primaryContext = canvas.getContext('webgpu');
  if (!primaryContext) {
    throw rendererError(gpuError('canvas', 'The canvas could not start WebGPU.'));
  }

  const captureFrame = paintDebugEnabled && options.debugBridge;
  let halfRounding: Promise<HalfRounding> | undefined;
  primaryContext.configure({
    device,
    format,
    alphaMode: 'opaque',
    ...(captureFrame ? { usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC } : {})
  });
  resources.keep({ destroy: () => primaryContext.unconfigure() });

  const selection = resources.keep(createSelectionOverlay(root, format));
  let animateSelection = true;
  /** Magnified pixels blend smoothly; off, they are flat squares, as `setPixelView` says. */
  let smoothPixels = true;
  let pixelGrid = false;
  /** Layers blend in linear light, as `setLinearBlending` says; in encoded sRGB until then. */
  let linearBlending = false;
  /** The mask shown as the red overlay; see `setMaskOverlay`. */
  let maskOverlay: { mask: LayerMask; strength: number } | undefined;
  const virtual = options.virtualTexture
    ? resources.keep(
        createVirtualTexture(
          root,
          async (pixels) => (pixels instanceof Uint8Array ? pixels : options.readTile!(pixels)),
          () => {
            targets.invalidate();
            options.onRefine?.();
          },
          (error) => options.onError?.(error),
          options.overviewStorage,
          () => smoothPixels
        )
      )
    : undefined;
  const targets = resources.keep(
    createTargetViews(root, format, {
      virtual,
      selection,
      contextError: () => rendererError(gpuError('canvas', 'The canvas target could not start WebGPU.'))
    })
  );
  targets.attach(canvas, primaryContext);

  // Match virtual pages so touching a magnified tile does not change existing artwork's filtering.
  const sampler = root.createSampler({ minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear' });
  const interactive = !!options.onPaintProgress;
  const generateMipmaps = comparisons.batchedMipmaps === false ? undefined : createTileMipmaps(root, interactive);
  const ensureMipmaps = createMipmapEnsurer(generateMipmaps);
  const displayCache = resources.keep(createDisplayCache(root, sampler, generateMipmaps));
  const stroke = createStrokeData();
  const residency = resources.keep(createTileResidency(root, sampler, stroke, options));
  const raster = resources.keep(
    createStrokeRaster(root, { stroke, residency, displayCache, targets, sampler, paintBounds, allowsTile, clip, streamed: !!virtual })
  );
  const solverHost = createBrushSolverHost({
    stroke,
    residency,
    displayCache,
    raster,
    ensureMipmaps,
    paintBounds,
    allowsTile,
    clip,
    linearBlending: () => linearBlending,
    onPaintProgress: options.onPaintProgress,
    comparisons
  });
  const solvers = resources.keep(
    await createBrushSolverRegistry<BrushSolverFactory>(
      { ...defaultBrushSolvers, ...options.brushSolvers },
      (factory, capture) => factory(root, { ...solverHost, capture }),
      (factory) => !!factory.background
    )
  );
  const { retouch } = solvers;
  type MixerCommand = Parameters<NonNullable<typeof retouch>['mixerCommand']>;
  let pendingContact: symbol | undefined;
  const strokes = createStrokeState(stroke, {
    residency,
    targets,
    displayCache,
    invalidateOverview: () => virtual?.invalidate(),
    streaming: !!virtual,
    allowsTile,
    sharedScratch: comparisons.sharedScratch
  });
  const floating = resources.keep(
    createFloatingPixels(root, (keys) => {
      if (keys === 'all') {
        targets.invalidate();
        return;
      }

      for (const key of keys) {
        targets.mark(key);
      }
    })
  );
  const composer = createFrameComposer(
    root,
    format,
    {
      stroke,
      residency,
      raster,
      displayCache,
      ensureMipmaps,
      virtual,
      floating,
      animateSelection: () => animateSelection,
      smoothPixels: () => smoothPixels,
      pixelGrid: () => pixelGrid,
      linearBlending: () => linearBlending,
      overlay: () => maskOverlay
    },
    {
      ...comparisons, interactive, cacheTiles: options.cacheTiles, onPresent: options.onPresent,
      shouldNotifyPresent: options.shouldNotifyPresent
    }
  );
  resources.keep(composer);

  function recomposite() {
    for (const target of targets.all()) {
      target.dropFallback();
    }

    virtual?.invalidate();
    targets.recompose();
  }

  return {
    /** The source renderer's limits relevant to presentation and stroke diagnostics. */
    get deviceLimits() {
      return { maxTextureDimension2D: device.limits.maxTextureDimension2D, maxTextureArrayLayers: device.limits.maxTextureArrayLayers };
    },
    /** Captures transient tool paint for a planned renderer replacement, never for document autosave. */
    async snapshotTools(): ReturnType<NonNullable<typeof retouch>['snapshot']> {
      if (stroke.current) {
        throw new Error('Finish or cancel the stroke before replacing the renderer.');
      }

      return retouch?.snapshot() ?? { version: 1 };
    },
    /** Validates the complete payload before mutating any device resources. Empty state clears prior tools. */
    restoreTools(input: unknown) {
      if (stroke.current) {
        throw new Error('Finish or cancel the stroke before restoring tool paint.');
      }

      retouch?.restore(input);
    },
    /** Changes idle Mixer wells without starting a stroke or touching document/history state. */
    mixerCommand(action: MixerCommand[0], key: MixerCommand[1], color: MixerCommand[2], settings: MixerCommand[3]) {
      retouch?.mixerCommand(action, key, color, settings);
    },
    /** Loads a single document pixel or a brush-sized color patch; presentation/background pixels are excluded. */
    async loadMixerFromCanvas(load: Parameters<NonNullable<typeof retouch>['loadMixerFromCanvas']>[0]) {
      if (stroke.current) {
        throw new Error('Finish or cancel the stroke before loading canvas paint.');
      }

      await retouch?.loadMixerFromCanvas(load);
    },
    /** Detaches a target after any in-flight render. The caller owns its canvas element. */
    releaseTarget(targetCanvas: OffscreenCanvas | HTMLCanvasElement) {
      targets.release(targetCanvas);
    },
    /** Replaces display-only stamps; these never enter readback, history or saved tiles. */
    preview(dabs: readonly BrushMark[]) {
      strokes.preview(dabs);
    },
    /**
     * How pixels show up close: `smooth` blends magnified pixels into each other, otherwise they are flat squares with
     * edges smoothed over one screen pixel, as image editors show them (minified views are smooth either way);
     * `grid` outlines each document pixel from `pixelGridZoom`, in presented frames only. Redraws the views.
     */
    setPixelView(view: { smooth: boolean; grid: boolean }) {
      if (view.smooth !== smoothPixels || view.grid !== pixelGrid) {
        smoothPixels = view.smooth;
        pixelGrid = view.grid;
        targets.invalidate();
      }
    },
    /**
     * Keeps the strokes that follow inside the selection `mask`: every engine, retouch tool and eraser then changes
     * pixels only in proportion to its coverage. `undefined` stops clipping.
     */
    clipStroke(mask: SelectionMask | undefined) {
      clip.set(mask);
    },
    /** Composites every layer in linear light, or in encoded sRGB; see `mergeTilePixels`. Redraws the views. */
    setLinearBlending(linear: boolean) {
      if (linear !== linearBlending) {
        linearBlending = linear;
        targets.invalidate();
      }
    },
    /**
     * Shows `mask`'s hidden coverage as a red overlay over presented frames, `strength` (0–1, half by default) where it
     * hides everything, or stops with `undefined`. Like the selection outline it is never composed, so exports,
     * captures, colour sampling and thumbnails never show it. Redraws the views when it changes.
     */
    setMaskOverlay(mask: LayerMask | undefined, strength = 0.5) {
      const same = maskOverlay?.mask === mask && (mask === undefined || maskOverlay?.strength === strength);
      if (!same) {
        maskOverlay = mask && { mask, strength };
        targets.invalidate();
      }
    },
    resampleTiles: createTileResampler(root),
    /** Outlines the selection `mask` over the view, outside committed artwork and exports. */
    setSelection(mask: SelectionMask, animate = true) {
      selection.set(mask);
      animateSelection = animate;
    },
    /** Shows a selection gesture before it applies, or stops with `undefined`; see `SelectionPreview`. */
    previewSelection(preview: SelectionPreview | undefined) {
      selection.preview(preview);
    },
    /** Whether a selection or a shape being drawn is outlined, so that the outline animates. */
    showsSelection: () => selection.visible(),
    /**
     * Shows pixels lifted off a layer, moved, until replaced or cleared with `undefined`; see `FloatingPixels`. They
     * appear in presented frames and exports of the view, never in tiles, history or saved documents. Visible pages upload
     * on demand and stay resident across moves.
     */
    setFloating(next: FloatingPixels | undefined) {
      floating.set(next);
    },
    /** Moves the shown floating pixels, reusing their cached pages. */
    moveFloating(
      matrix: FloatingPixels['matrix'],
      interpolation: FloatingPixels['interpolation'],
      warp?: FloatingPixels['warp']
    ) {
      floating.move(matrix, interpolation, warp);
    },
    /**
     * Keeps the presented frame of every target until the changed overview is resident at the same camera, as after
     * a stroke: committed pixels replacing a preview, such as floating pixels, appear without a blurred interim.
     * Call after `restore`, which drops held frames.
     */
    holdPresented() {
      for (const target of targets.all()) {
        target.holdPreview();
        if (virtual) {
          target.damage.invalidate();
        }
      }
    },
    /** Makes the current low-resolution image resident, rebuilding only edited branches. */
    prepareOverview: async (layers: Layer[], prepared?: PreparedOverview) => {
      await virtual?.prepare(layers, prepared);
    },
    /** Configures on-demand profiling of the primary viewport. */
    setPassTiming: composer.setPassTiming,
    /** Resident texture budget is bounded; the count also includes active-stroke resources. */
    stats() {
      const virtualStats = virtual?.stats();
      const tiles = residency.stats();
      const frame = composer.stats();
      const display = displayCache.stats();
      const gpuBytesByOwner = {
        raster: raster.bytes(),
        solvers: solvers.bytes(),
        tiles: tiles.bytes,
        selection: selection.bytes(),
        floating: floating.bytes(),
        virtual: virtualStats?.gpuBytes ?? 0,
        targets: targets.bytes(),
        display: display.bytes
      };

      return {
        residentTiles: tiles.residentTiles,
        samplingScratchTiles: tiles.samplingScratchTiles,
        readback: tiles.readback,
        previewTileDraws: frame.previewTileDraws,
        viewportUpdate: frame.viewportUpdate,
        sourceTileDraws: frame.sourceTileDraws,
        folderLevels: frame.folderLevels,
        scratchTextures: frame.scratchTextures,
        reusedLayers: frame.reusedLayers,
        passTimings: frame.passTimings,
        virtual: virtualStats,
        displayTiles: display.tiles,
        brushTextures: solvers.textureStats(),
        /** Estimated bytes by owner. Tile residency includes the readback queue and stroke scratch. */
        gpuBytesByOwner,
        gpuBytes: Object.values(gpuBytesByOwner).reduce((sum, bytes) => sum + bytes, 0)
      };
    },
    /** Virtual-texture pages for `target`, defaulting to the primary canvas even after secondary renders. */
    debugPages: (target = canvas) => targets.get(target)?.pages()?.debug() ?? [],
    /** Occupied visible-layer tiles, including the active stroke, for the optional wireframe overlay. */
    debugTiles(layers: Layer[]) {
      const keys = new Set<string>();
      for (const layer of layers) {
        if (!layer.visible || layer.opacity <= 0) {
          continue;
        }

        for (const key of layer.tiles.keys()) {
          keys.add(key);
        }

        for (const key of strokes.activeKeys(layer)) {
          keys.add(key);
        }
      }

      return [...keys];
    },
    supportsPaintRound: true,
    /** Begins synchronously for ready solvers. Await a compiling solver before submitting marks or previews.
     * A first-use factory supplies this engine in renderers without a registered override.
     */
    begin(layer: Layer, brush: Brush, solverId?: string, settings?: unknown, firstUse?: BrushSolverFactory) {
      if (settings !== undefined && solverId === undefined) {
        throw new Error('Brush settings require an explicit solver ID.');
      }

      if (pendingContact || stroke.current) {
        throw new Error('Finish the current stroke before beginning another.');
      }

      const solver = solvers.get(solverId ?? 'round', firstUse);
      if (!(solver instanceof Promise)) {
        strokes.begin(layer, () => solver.prepare(layer, brush, settings));
        return;
      }

      const contact = Symbol();
      pendingContact = contact;
      return solver
        .then((ready) => {
          if (pendingContact === contact) {
            strokes.begin(layer, () => ready.prepare(layer, brush, settings));
          }
        })
        .finally(() => {
          if (pendingContact === contact) {
            pendingContact = undefined;
          }
        });
    },
    /** Samples current pixels for canvas-dependent tools, excluding disposable previews.
     * The borrowed GPU patch remains valid until the next capture or renderer disposal.
     * Call only between submitted paint operations; all renderer operations are serialized by the runtime.
     */
    captureRegion: solvers.captureRegion,
    /** Reads one committed active-layer pixel, excluding display/background and uncommitted stroke pixels.
     * Resolves cold tile references through storage; does not introduce a GPU readback.
     */
    async readCommittedPixel(layer: Layer, point: Point): Promise<Uint8Array> {
      const x = Math.floor(point.x),
        y = Math.floor(point.y);
      const tx = Math.floor(x / TILE_SIZE),
        ty = Math.floor(y / TILE_SIZE);
      const pixels = await residency.readTile(layer.tiles.get(`${tx},${ty}`));
      const offset = ((y - ty * TILE_SIZE) * TILE_SIZE + x - tx * TILE_SIZE) * 4;
      return pixels ? unpackTile(pixels).slice(offset, offset + 4) : new Uint8Array(4);
    },
    /** Reads the presented colors around `point`, in CSS pixels of a `size` view of `target`, as opaque RGBA: a
     * square of `area` CSS pixels per side, in backing pixels and within the view. See `readPresented`, which reads the
     * last composed frame; render first for an up-to-date image.
     */
    async readPresentedArea(point: Point, size: ViewSize, area = 1, target = canvas) {
      const view = targets.get(target)?.view;
      if (!view) throw new Error('Render the canvas before reading its colors.');
      return (await readPresented(target, presentedSampleRect(point, size, view, area))).data;
    },
    readPresented,
    readComposed,
    /** Paint accumulates by tile; canvas-sampling tools transport pixels in stamp order. */
    async paint(dabs: readonly BrushMark[]) {
      const solver = stroke.current?.solver;
      if (solver?.paint) {
        await solver.paint(dabs);
      } else {
        await raster.paint(dabs);
      }
    },
    /** Commits touched pixels in bounded readback chunks; retains reusable GPU resources for subsequent strokes. */
    finish(): Promise<TileChange[]> {
      return strokes.finish();
    },
    /** Discards preview pixels and restores the committed document on the next render. */
    cancel() {
      pendingContact = undefined;
      strokes.cancel();
    },
    /** Drops every cached pixel after an import or a failed stroke; committed tiles reload on demand. */
    reset() {
      pendingContact = undefined;
      strokes.reset();
    },
    /** Reloads only `changes` after undo, redo or a selection edit, and recomposites for layer changes.
     * Resident tiles of other layers stay cached; tiles of layers missing from `layers` return to the spare pool.
     * Display-cache entries and overview pages check tile versions themselves. Call only between strokes.
     */
    restore(changes: readonly TileChange[], layers: readonly Layer[]) {
      if (stroke.current) {
        throw new Error('Finish or cancel the stroke before restoring tiles.');
      }

      const present = new Set(layers.map((layer) => layer.id));
      // Mask planes keep their tiles while their masks are there; see `maskPlane`.
      for (const layer of layers as readonly ShownLayer[]) {
        if (layer.mask) present.add(layer.mask.id);
        for (const chain of [layer.group, layer.clipGroup]) {
          for (let folder = chain; folder; folder = folder.parent) {
            if (folder.mask) present.add(folder.mask.id);
            for (const { coverage } of folder.coats ?? []) present.add(coverage.id);
          }
        }
      }

      const changed = new Set(changes.map((change) => tileId(change.layerId, change.key)));
      // Tile keys never contain '/', so the last separator ends the layer id even if the id contains one.
      const stale = (id: string) => changed.has(id) || !present.has(id.slice(0, id.lastIndexOf('/')));
      residency.releaseWhere(stale);
      displayCache.removeWhere(stale);
      for (const change of changes) {
        targets.mark(change.key);
      }

      recomposite();
    },
    /** Redraws where derived tiles changed, such as the coverage of layer effects, and reloads them on demand. */
    refreshTiles(changes: readonly Pick<TileChange, 'layerId' | 'key'>[]) {
      const changed = new Set(changes.map((change) => tileId(change.layerId, change.key)));
      residency.releaseWhere((id) => changed.has(id));
      displayCache.removeWhere((id) => changed.has(id));
      for (const { key } of changes) {
        targets.mark(key);
      }
    },
    /** Rebuilds the viewport without evicting tile resources. Also permits comparison with a full redraw. */
    invalidateView() {
      targets.invalidate();
    },
    /** Layer order, visibility, opacity or blend changed, or a layer was added or removed. Recomposites every
     * target and recomputes virtual-texture coverage; committed tile caches stay resident.
     */
    recomposite,
    /** Returns a deleted layer's resident tiles to the spare pool and drops its display textures.
     * Call only between strokes; undo that restores the layer re-reads its committed tiles.
     */
    releaseLayer(layerId: string) {
      if (stroke.current?.layer.id === layerId) {
        throw new Error('Finish or cancel the stroke before deleting its layer.');
      }

      // Tile keys never contain '/', so the last separator ends the layer id even if the id contains one.
      const owned = (id: string) => id.slice(0, id.lastIndexOf('/')) === layerId;
      residency.releaseWhere(owned);
      displayCache.removeWhere(owned);
    },
    /** Captures the target LOD used for drawing this layer, including viewport and sparse-page budgets. */
    brushLod(layers: Layer[], layer: Layer, camera: Camera, size: ViewSize, dpr: number) {
      const scale = renderScale(size, dpr, device.limits.maxTextureDimension2D);
      return virtual?.streams(layers)
        ? virtual.brushLod(layers, layer, camera, size, scale)
        : viewLod(camera.zoom, scale);
    },
    /** Rebuilds changed screen regions of `target` (the construction canvas by default), attaching it on first
     * use; camera/layer changes rebuild the full view. Cached output survives tile eviction.
     */
    async render(layers: ShownLayer[], camera: Camera, size: ViewSize, dpr: number, exact = false, target = canvas) {
      if (disposed) {
        throw new Error('The renderer is disposed.');
      }

      await stroke.current?.solver.flush?.(false);
      const view = targets.attach(target);
      await composer.render(view, layers, camera, size, dpr, exact);
    },
    /**
     * Renders `target`, a small picture of the drawing that is read once, at one backing pixel per pixel of `size`: as
     * the canvas shows it, from the streamed pages, and again once those it lacks have loaded, for a moment at most.
     */
    async renderRefined(layers: ShownLayer[], camera: Camera, size: ViewSize, target: OffscreenCanvas) {
      for (let attempt = 0; attempt < 3; attempt++) {
        await this.render(layers, camera, size, 1, false, target);
        const coarse = targets.get(target)?.pages()?.debug().some((page) => !page.resident || page.fallback);
        if (!virtual || !coarse) {
          return;
        }

        await Promise.race([virtual.whenIdle(), new Promise((resolve) => setTimeout(resolve, 150))]);
      }
    },
    /** Applies GPU backpressure to the worker frame scheduler, without blocking incoming messages. */
    async submitted() {
      await device.queue.onSubmittedWorkDone();
    },
    ...(paintDebugEnabled ? {
      /** Presents and copies the configured primary canvas, including its WebGPU overlays, as RGBA. */
      async readDebugPresented(layers: ShownLayer[], camera: Camera, size: ViewSize, dpr: number, rect?: PixelRect) {
        const target = targets.get(canvas);
        if (!captureFrame || !target) {
          throw new Error('The primary canvas is not configured for debug frame capture.');
        }

        let readback: ReturnType<typeof encodeReadback> | undefined;
        try {
          await composer.render(target, layers, camera, size, dpr, false, (texture, encoder) => {
            const width = rect?.width ?? texture.width;
            const height = rect?.height ?? texture.height;

            if (!presentedReadbackFits(width, height)) {
              const bytes = presentedReadbackBytes(width, height);
              const sizeText = Number.isFinite(bytes) ? String(bytes) : 'too many';
              throw new Error(
                `Presented frame ${width}×${height} is ${sizeText} bytes, above the ${maxPresentedReadbackBytes}-byte readback budget. Request a smaller rect.`
              );
            }

            readback = encodeReadback(texture, encoder, rect);
          });
          if (!readback) {
            throw new Error('The renderer is still holding the previous frame while its overview loads.');
          }

          const result = await readback.read();
          if (format === 'bgra8unorm') {
            const { data } = result;
            for (let pixel = 0; pixel < data.length; pixel += 4) {
              const blue = data[pixel]!;
              data[pixel] = data[pixel + 2]!;
              data[pixel + 2] = blue;
            }
          }

          return result;
        } finally {
          readback?.destroy();
        }
      },
      /**
       * Renders the primary canvas and copies its 8-bit composed image in backing pixels, as `composeStack` stores it:
       * premultiplied, before paper and overlays. Also returns the composed image's size.
       */
      async readDebugComposed(layers: ShownLayer[], camera: Camera, size: ViewSize, dpr: number, rect?: PixelRect) {
        const target = targets.get(canvas);
        if (!captureFrame || !target) {
          throw new Error('The primary canvas is not configured for debug frame capture.');
        }

        let readback: ReturnType<typeof encodeReadback> | undefined;
        let frame: { width: number; height: number } | undefined;
        try {
          await composer.render(target, layers, camera, size, dpr, false, (_swapchain, encoder) => {
            const composed = root.unwrap(target.view!.composed);
            frame = { width: composed.width, height: composed.height };
            readback = encodeReadback(composed, encoder, rect);
          });
          if (!readback || !frame) {
            throw new Error('The renderer is still holding the previous frame while its overview loads.');
          }

          return { ...(await readback.read()), frame };
        } finally {
          readback?.destroy();
        }
      },
      /** How this device rounds writes to the 16-bit float composition levels; measured once. */
      debugHalfRounding: () => {
        halfRounding ??= detectHalfRounding(device).catch((error: unknown) => {
          // A failed measurement, such as one on a lost device, must not be remembered as the answer.
          halfRounding = undefined;
          throw error;
        });

        return halfRounding;
      },
      /** Finishes asynchronous page refinement for the views drawn so far. */
      whenOverviewIdle: () => virtual?.whenIdle() ?? Promise.resolve(),
      /** Triggers the native WebGPU event handled by the renderer's device failure listener. */
      async injectGpuFault(fault: 'device-lost' | 'renderer-error') {
        if (fault === 'device-lost') {
          device.destroy();
        } else {
          const buffer = device.createBuffer({ label: 'Paint debug validation fault', size: 4, usage: GPUBufferUsage.COPY_SRC });
          try {
            // Writing to a buffer without COPY_DST is a WebGPU validation error. Flush it even on an idle canvas.
            device.queue.writeBuffer(buffer, 0, new Uint32Array([0]));
            await device.queue.onSubmittedWorkDone();
          } finally {
            buffer.destroy();
          }
        }
      }
    } : {}),
    /** Releases this device and all resources. Does not modify committed document snapshots. */
    destroy() {
      pendingContact = undefined;
      try {
        stroke.current?.solver.release?.(false);
      } finally {
        stroke.current = undefined;
        stroke.tiles.clear();
        resources.destroy();
      }
    }
  };
}

/** Borrows `borrowed`, or opens and registers a new device so a later construction failure destroys it. */
async function openDevice(borrowed: GPUDevice | undefined, keep: KeepGpuResource) {
  if (borrowed) {
    return borrowed;
  }

  if (!navigator.gpu) {
    throw rendererError(
      gpuError('unavailable', 'WebGPU is unavailable. Open this page in a browser with WebGPU support.')
    );
  }

  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) {
    throw rendererError(
      gpuError(
        'adapter',
        'WebGPU found no usable GPU adapter. Turn on hardware acceleration, or use a device with a supported GPU; ' +
          'the iOS Simulator has none.'
      )
    );
  }

  try {
    return keep(await adapter.requestDevice({ requiredFeatures: timingFeatures(adapter) }));
  } catch (cause) {
    throw rendererError(gpuError('device', 'The WebGPU device could not be created.', cause));
  }
}

/** Reports the first device loss or uncaptured error once, never after disposal. The listener is released with
 * the renderer.
 */
function watchDeviceFailures(
  device: GPUDevice,
  disposed: () => boolean,
  onLost: (message: string, error: GpuError) => void,
  keep: KeepGpuResource
) {
  let failed = false;
  const fail = (error: GpuError) => {
    if (disposed() || failed) {
      return;
    }

    failed = true;
    onLost(error.message, error);
  };

  void device.lost.then((info) =>
    fail(gpuError('lost', info.message || 'The graphics device was disconnected.', info))
  );
  const uncapturedError = (event: GPUUncapturedErrorEvent) => fail(uncapturedGpuError(event.error));
  device.addEventListener('uncapturederror', uncapturedError);
  keep({ destroy: () => device.removeEventListener('uncapturederror', uncapturedError) });
}

/** Wraps a typed failure in an Error so ordered runtime queues keep its message; `cause` carries the code. */
function rendererError(error: GpuError) {
  return new Error(error.message, { cause: error });
}

/** Classifies an uncaptured device error. Validation errors are programming errors and remain terminal. */
function uncapturedGpuError(error: GPUError): GpuError {
  const validation = typeof GPUValidationError !== 'undefined' && error instanceof GPUValidationError;
  return gpuError(validation ? 'validation' : 'device', error.message, error);
}

/** Backing-pixel square around a CSS point, clipped to fit the presented frame. */
export function presentedSampleRect(point: Point, size: ViewSize, view: ViewSize, area: number) {
  const side = Math.min(view.width, view.height, Math.max(1, Math.round((area * view.width) / size.width)));
  const clamp = (value: number, length: number) => Math.min(length - side, Math.max(0, Math.floor(value)));
  const x = clamp((point.x / size.width) * view.width - side / 2 + 0.5, view.width);
  const y = clamp((point.y / size.height) * view.height - side / 2 + 0.5, view.height);
  return { x, y, width: side, height: side };
}

import type { commandBatch } from '@app-game/paint-gpu/commandBatch';
import { d, type TgpuRoot } from 'typegpu';
import { TILE_SIZE } from '../brush';
import { screenToWorld, type Camera, type ViewSize } from '../camera';
import type { Layer } from '../document';
import { maskCoverage, type LayerMask } from '../layerMask';
import type { DirtyRegion as Region } from './dirtyRegion';
import type { createDisplayCache } from './displayCache';
import type { FloatingPixelsState } from './floatingPixels';
import { isMaskPlane, maskPlane } from './maskPlane';
import * as shader from './shaders';
import type { StrokeRaster } from './strokeRaster';
import type { StrokeData } from './strokeState';
import type { TargetView, ViewTextures } from './targetView';
import type { TileResidency } from './tileResidency';
import { clearAttachment, MAX_RESIDENT_TILES, tileCoordinates, tileId, type createMipmapEnsurer } from './tileTextures';
import { visibleTileKeys } from './visibleTileKeys';

type Frame = ReturnType<typeof commandBatch>;

type TileDrawingOptions = {
  /** Resolve frequently used pipelines before an interactive stroke. */
  interactive?: boolean;
  cacheTiles?: number;
  displayCache?: boolean;
  adaptiveMipmaps?: boolean;
  batchViewMipmaps?: boolean;
};

/** Records the sources of viewport layers and masks, loading only tiles intersecting the damage clip. */
export function createFrameLayerDraw(
  root: TgpuRoot,
  deps: {
    stroke: StrokeData;
    residency: TileResidency;
    raster: StrokeRaster;
    displayCache: ReturnType<typeof createDisplayCache>;
    ensureMipmaps: ReturnType<typeof createMipmapEnsurer>;
    floating: FloatingPixelsState;
    /** Whether magnified pixels blend smoothly rather than show as flat squares; see `tileFragment`. */
    smoothPixels: () => boolean;
  },
  options: TileDrawingOptions,
  stats: { sourceTileDraws: number; previewTileDraws: number }
) {
  const { stroke, residency, displayCache } = deps;
  // Tile buffers survive pixel edits and can be recycled for another coordinate or target.
  const placements = new WeakMap<object, string>();
  const tilePipeline = root.createRenderPipeline({
    vertex: shader.tileVertex,
    fragment: shader.tileFragment,
    targets: { format: 'rgba8unorm' }
  });

  if (options.interactive) {
    root.unwrap(tilePipeline);
  }

  /** Binds the tile sources to one frame's clip and view state. */
  return function layerSources(
    frame: Frame,
    view: ViewTextures,
    region: Region,
    camera: Camera,
    size: ViewSize,
    scale: number,
    exact: boolean,
    pages: ReturnType<TargetView['pages']>,
    stream: boolean
  ) {
    const { width, height } = view;
    const left = (region.x * size.width) / width,
      top = (region.y * size.height) / height;
    const right = ((region.x + region.width) * size.width) / width,
      bottom = ((region.y + region.height) * size.height) / height;
    const corners = [
      screenToWorld({ x: left, y: top }, camera, size),
      screenToWorld({ x: right, y: top }, camera, size),
      screenToWorld({ x: left, y: bottom }, camera, size),
      screenToWorld({ x: right, y: bottom }, camera, size)
    ];
    const bounds = {
      minX: Math.min(...corners.map((p) => p.x)),
      maxX: Math.max(...corners.map((p) => p.x)),
      minY: Math.min(...corners.map((p) => p.y)),
      maxY: Math.max(...corners.map((p) => p.y))
    };
    const area = { width, height, region, bounds };
    return { drawLayer, drawMask, touch };

    /** Keeps the pages of a layer that this frame shows without drawing it: from an image of an earlier frame. */
    function touch(layer: Layer) {
      if (stream && !exact && !layer.adjustment && layer.visible && layer.opacity > 0) {
        pages!.plan(layer, camera, size, scale, frame.flush);
      }
    }

    /**
     * Draws `layer`'s pixels in the damaged region into `view.layer`: streamed pages, resident or display-cache
     * tiles, the active stroke's output and floating pixels. Returns false when nothing needs compositing.
     */
    async function drawLayer(layer: Layer) {
      const active = stroke.current?.layer.id === layer.id;
      const floats = deps.floating.layerId() === layer.id;
      let streamed = false;
      if (stream && !exact) {
        const planned = pages!.plan(layer, camera, size, scale, frame.flush);
        const pass = frame.encoder().beginRenderPass({
          colorAttachments: [{ view: view.layerRender, loadOp: 'clear', storeOp: 'store' }]
        });
        pass.setScissorRect(region.x, region.y, region.width, region.height);
        planned.draw(pass);
        // A cold layer keeps the original complete-tile path until background coverage is ready.
        streamed = !active || planned.covered;
        pass.end();
      }

      if (!streamed || active) {
        const drawn = await drawTiles(
          frame,
          view.layerRender,
          layer,
          active,
          streamed,
          exact,
          camera,
          size,
          scale,
          area
        );
        if (!drawn) {
          if (!floats) {
            return false;
          }

          // Floating pixels may move over a part of their layer without pixels of its own.
          clearAttachment(frame.encoder(), view.layerRender);
        }
      }

      if (floats) {
        await deps.floating.render(frame.encoder(), view.layerRender, region, camera, size, bounds, scale);
      }

      return true;
    }
    /**
     * Draws `mask`'s coverage in the damaged region into `view.mask()`: its tiles, including the active stroke's
     * output when the stroke paints the mask, over its `outside` coverage everywhere else.
     */
    async function drawMask(mask: LayerMask) {
      const target = view.mask();
      const plane = maskPlane(mask);
      const outside = mask.outside / 255;
      const clearValue = { r: outside, g: outside, b: outside, a: 1 };
      const active = stroke.current?.layer.id === plane.id;
      const drawn = await drawTiles(
        frame,
        target.render,
        plane,
        active,
        false,
        exact,
        camera,
        size,
        scale,
        area,
        clearValue
      );
      if (!drawn) {
        const pass = frame.encoder().beginRenderPass({
          colorAttachments: [{ view: target.render, loadOp: 'clear', clearValue, storeOp: 'store' }]
        });
        pass.end();
      }

      return target;
    }
  };

  /**
   * Draws a layer's resident/display tiles (and, for the active stroke, its output and preview tail) into
   * `layerTarget`, replacing streamed pixels. Returns false when nothing needs compositing for this layer.
   */
  async function drawTiles(
    frame: Frame,
    layerTarget: GPUTextureView,
    layer: Layer,
    active: boolean,
    streamed: boolean,
    exact: boolean,
    camera: Camera,
    size: ViewSize,
    scale: number,
    area: {
      width: number;
      height: number;
      region: { x: number; y: number; width: number; height: number };
      bounds: { minX: number; maxX: number; minY: number; maxY: number };
    },
    /** What the first batch clears `layerTarget` to: transparent, or a mask's `outside` coverage. */
    clearValue?: GPUColor
  ) {
    const { region } = area;
    // Committed pixels already come from the pyramid. Only the active stroke's output
    // replaces those pixels; scanning/loading every document tile here defeats virtual texturing.
    const visible = visibleTileKeys(
      layer,
      active ? stroke.tiles : undefined,
      active && !exact ? stroke.tail : undefined,
      streamed,
      area.bounds
    );
    if (!visible.length && !streamed) {
      return false;
    }

    const sharp = deps.smoothPixels() ? 0 : 1;
    const projection = `${size.width},${size.height},${camera.x},${camera.y},${camera.zoom},${camera.angle},${camera.mirrored},${sharp}`;
    const batchSize = Math.min(
      stroke.tail.size && !exact ? 8 : 64,
      Math.max(1, options.cacheTiles ?? MAX_RESIDENT_TILES)
    );
    for (let offset = 0; offset < visible.length; offset += batchSize) {
      const keys = visible.slice(offset, offset + batchSize);
      const batch = [];
      // Loaded but undrawn members; loading the rest of the batch must not evict them.
      const pinned = new Set<string>();
      let tailSlot = 0;
      for (const key of keys) {
        const [x, y] = tileCoordinates(key);
        const id = tileId(layer.id, key);
        // Display evicted active output without restoring its full-size brush mask/base.
        // Only actual painting may bring that scratch state back into the working set.
        const snapshot = stroke.tiles.get(id);
        // An evicted tile owns a pending snapshot, not an empty/committed replacement.
        const resident = residency.get(id);
        if (!resident) {
          await residency.awaitSnapshots([snapshot?.pending]);
        }

        const source = snapshot?.output ?? layer.tiles.get(key)!;
        const tail = active && !exact ? stroke.tail.get(key) : undefined;
        // Stroke output shows as it was read back; a mask plane's committed tiles show their coverage, one channel.
        const coverage = isMaskPlane(layer) && !snapshot?.output;
        const pixels = async () =>
          coverage
            ? maskCoverage(await residency.readTile(source), layer.maskOf.outside)
            : (await residency.readTile(source))!;
        // Presenting a frame must not reorder the brush's working set in viewport traversal order.
        // A tail still needs a full-resolution tile and may load one on a miss.
        let tile = resident ?? (
          tail || options.displayCache === false
            ? await residency.ensure(layer, key, frame, pinned)
            : (displayCache.find(id, source, camera.zoom * scale, frame.flush) ??
              displayCache.get(
                id,
                await pixels(),
                camera.zoom * scale,
                source,
                frame.flush,
                coverage ? 'r8unorm' : 'rgba8unorm',
                options.batchViewMipmaps === false ? undefined : frame
              ))
        );
        pinned.add(id);
        if (tail) {
          // prepareTail submits its own copies: encoded source clears must run first, and earlier
          // batches may still sample the pooled tail tiles it rewrites.
          frame.flush();
          tile = deps.raster.prepareTail(residency.get(id)!, !!snapshot, tail, tailSlot++, x, y);
        }

        const placement = `${projection}:${key}`;
        if (placements.get(tile.camera) !== placement) {
          tile.camera.write({
            size: d.vec2f(size.width, size.height),
            zoom: camera.zoom,
            angle: camera.angle,
            mirror: camera.mirrored ? -1 : 1,
            sharp,
            offset: d.vec2f(x * TILE_SIZE - camera.x, y * TILE_SIZE - camera.y)
          });
          placements.set(tile.camera, placement);
        }

        batch.push(tile);
      }

      // Load the entire bounded tile batch before encoding mipmaps. Loading can
      // evict textures or submit tail updates; no unsubmitted mip writes may span it.
      // The mip passes and their display reads then share the frame's submission.
      for (const tile of batch) {
        // Magnified tiles sample level zero. Build the mip chain only when a view needs it.
        const mipScale = camera.zoom * Math.min(area.width / size.width, area.height / size.height);
        if (mipScale < 1) {
          // Keep one level beyond the ideal LOD for trilinear filtering and viewport rounding.
          // Coarse cache entries already represent fewer texels across the same document tile.
          const required =
            options.adaptiveMipmaps === false
              ? 8
              : Math.ceil(Math.log2(tile.texture.props.size[0] / (TILE_SIZE * mipScale))) + 1;
          deps.ensureMipmaps(tile, required, options.batchViewMipmaps === false ? undefined : frame.encoder());
        }
      }

      const pass = frame.encoder().beginRenderPass({
        colorAttachments: [
          {
            view: layerTarget,
            loadOp: offset === 0 && !streamed ? 'clear' : 'load',
            ...(clearValue ? { clearValue } : {}),
            storeOp: 'store'
          }
        ]
      });
      pass.setScissorRect(region.x, region.y, region.width, region.height);
      // No blending: output includes the pre-stroke base and may be completely transparent
      // after erasing. Replace the layer pixels before applying its opacity/blend exactly once.
      pass.setPipeline(root.unwrap(tilePipeline));
      for (const tile of batch) {
        pass.setBindGroup(0, root.unwrap(tile.viewGroup));
        pass.draw(6);
      }

      for (const key of keys) {
        if (active && stroke.tiles.has(tileId(layer.id, key))) {
          stats.previewTileDraws++;
        } else {
          stats.sourceTileDraws++;
        }
      }

      pass.end();
    }

    return true;
  }
}

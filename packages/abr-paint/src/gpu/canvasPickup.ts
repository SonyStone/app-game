import { planCanvasPickup, sampleMixing } from '@app-game/abr-brush/effects';
import { common, d, std, tgpu, type SampledFlag, type TgpuRoot, type TgpuTexture } from 'typegpu';
import { commandBatch } from './commandBatch';
import { commandSlots } from './commandSlots';
import { compositeFragment, compositeLayout } from './layerComposite';
export { planCanvasPickup } from '@app-game/abr-brush/effects';

/** World-space rectangle. Pixel centers, rather than tile origins, determine sampling. */
export type PickupRegion = { x: number; y: number; width: number; height: number };

/** Captures committed/current-stroke pixels into a reusable GPU patch for tools that sample the canvas.
 * The host supplies current level-zero tiles; pending writes must precede reads in the borrowed batch or be submitted.
 * getTile receives the highest mip needed by capture and must call flush(texture) before destroying/recycling a source; flush() submits unconditionally.
 * Each returned texture is borrowed; submit consumers or encode them in the same batch before recapturing.
 * Capture calls must be serialized. No GPU-to-CPU readback is performed by this module.
 */
export function createCanvasPickup<Layer extends PickupLayer>(
  root: TgpuRoot,
  getTile: (
    layer: Layer,
    key: string,
    minify: boolean,
    flush: (source?: TgpuTexture) => void,
    requiredMip: number
  ) => Promise<(TgpuTexture & SampledFlag) | undefined>
) {
  const sampler = root.createSampler({ minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear' });
  const mixing = root.createBuffer(d.u32).$usage('uniform');
  // A whole capture shares one placement upload. Texture bindings no longer depend on placement slots.
  const slots: Array<ReturnType<typeof createPlacements> | undefined> = Array(8);
  let nextSlot = 0;
  const smallSlots: Array<ReturnType<typeof createSmallPlacement> | undefined> = Array(32);
  const reserveSmall = commandSlots(smallSlots.length);
  const groups = new WeakMap<TgpuTexture, ReturnType<typeof root.createBindGroup<typeof tileLayout.entries>>>();
  let uploadedSampling: number | undefined;
  const layerParams = root.createBuffer(d.vec4f).$usage('uniform');
  const tilePipeline = root.createRenderPipeline({
    attribs: { placement: placementLayout.attrib },
    vertex: tileVertex,
    fragment: tileFragment,
    targets: { format: 'rgba8unorm' }
  });
  const smallPipeline = root.createRenderPipeline({
    vertex: smallTileVertex,
    fragment: smallTileFragment,
    targets: { format: 'rgba8unorm' }
  });
  const composite = root.createRenderPipeline({
    vertex: common.fullScreenTriangle,
    fragment: compositeFragment,
    targets: { format: 'rgba8unorm' }
  });
  const scratchPool = new Map<string, ReturnType<typeof createScratch>>();
  let scratchBytes = 0;
  let disposed = false,
    busy = false;
  return {
    /** Single-layer pickup ignores layer opacity/visibility by default. allLayers applies visible layers' blend/opacity.
     * linear decodes premultiplied sRGB before bilinear sampling, for Smudge/Blur working-space support.
     * Large regions are filtered into a bounded patch; maxDimension defaults to 1024 and cannot exceed 2048.
     */
    async capture(
      region: PickupRegion,
      layers: readonly Layer[],
      options: {
        allLayers?: boolean;
        /** With `allLayers`, the layers blend in linear light, as the document composites them; see `compositeLayout`. */
        linearBlending?: boolean;
        /** Adaptive pickup budget. Supplying one also selects level-zero sampling without mipmaps. */
        maxDimension?: number;
        exact?: boolean;
        linear?: boolean;
        /** Borrow a batch for single-layer capture; consumers must use this batch or submit it before texture reuse. */
        commands?: ReturnType<typeof commandBatch>;
      } = {}
    ) {
      if (disposed) throw new Error('Canvas pickup has been disposed.');
      if (busy) throw new Error('Canvas pickup calls must be serialized.');
      const plan = planCanvasPickup(region, options.maxDimension ?? 1024, options.exact);
      // Trilinear filtering needs at most the next level above its largest derivative.
      const ratio = Math.max(region.width / plan.width, region.height / plan.height);
      // A caller-supplied budget is an adaptive, approximate pickup: it reads level zero like Smooth sampling, so
      // tiles changed by the previous dab need no mip chain and consecutive dabs can share a submission.
      const sampling = options.linear ? pickupSampling.linear
        : options.maxDimension !== undefined ? pickupSampling.levelZero : pickupSampling.mipmapped;
      const minify = sampling === pickupSampling.mipmapped && ratio > 1;
      const requiredMip = minify ? Math.min(8, Math.ceil(Math.log2(ratio)) + 1) : 0;
      busy = true;
      if (uploadedSampling !== sampling) {
        options.commands?.flush();
        mixing.write(sampling);
        uploadedSampling = sampling;
      }
      try {
        const visible = options.allLayers ? layers.filter((layer) => layer.visible && layer.opacity > 0) : layers;
        const direct = visible.length === 1 && (!options.allLayers || visible[0]!.opacity === 1);
        const patch = acquireScratch(plan.width, plan.height, !direct, options.commands);
        let result = patch.a;
        let output = patch.b;
        // Current-layer pickup is already the final premultiplied image. It needs
        // neither a transparent base nor a full-screen identity composite per dab.
        // So is all-layer pickup of a single visible layer at full opacity: compositing it over the transparent base
        // returns its pixels in every blend mode.
        const commands = direct ? (options.commands ?? commandBatch(root.device)) : commandBatch(root.device);
        if (!direct) {
          // Layer compositing submits independently and must see earlier encoded dabs.
          options.commands?.flush();
          clear(root, patch.aView);
        }
        for (const layer of visible) {
          const targetView = direct ? patch.aView : patch.layerView!;
          const count = (plan.maxX - plan.minX + 1) * (plan.maxY - plan.minY + 1);
          const placements = count > 32 ? reservePlacements(region, plan) : undefined;
          const placedPipeline = placements ? tilePipeline.with(placementLayout, placements.buffer) : undefined;
          const pending = { commands, version: commands.version };
          const columns = plan.maxX - plan.minX + 1;
          let populated = false;
          let pass: GPURenderPassEncoder | undefined;
          const pendingSources = new Set<TgpuTexture>();
          const flush = (source?: TgpuTexture) => {
            if (source && !options.commands && !pendingSources.has(source)) return;
            pass?.end();
            pass = undefined;
            pendingSources.clear();
            commands.flush();
          };
          try {
            for (let y = plan.minY; y <= plan.maxY; y++)
              for (let x = plan.minX; x <= plan.maxX; x++) {
                // Smooth sampling explicitly reads level zero before decoding color.
                // Its unused mip chain must not be rebuilt for every changed source tile.
                const tile = await getTile(layer, `${x},${y}`, minify, flush, requiredMip);
                if (disposed) throw new Error('Canvas pickup was disposed during capture.');
                if (!tile) continue;
                let small: ReturnType<typeof createSmallPlacement> | undefined;
                if (!placements) {
                  const index = reserveSmall(commands, flush);
                  small = smallSlots[index] ??= createSmallPlacement();
                  small.buffer.write(
                    d.vec4f(
                      (x * 256 - region.x) / region.width,
                      (y * 256 - region.y) / region.height,
                      256 / region.width,
                      256 / region.height
                    )
                  );
                }
                pass ??= commands.encoder().beginRenderPass({
                  colorAttachments: [{ view: targetView, loadOp: populated ? 'load' : 'clear', storeOp: 'store' }]
                });
                if (placements) {
                  let group = groups.get(tile);
                  if (!group) {
                    group = root.createBindGroup(tileLayout, { image: tile, sampler, mixing });
                    groups.set(tile, group);
                  }
                  placedPipeline!
                    .with(pass)
                    .with(group)
                    .draw(6, 1, 0, (y - plan.minY) * columns + x - plan.minX);
                  pending.version = commands.version;
                  placements.pending = pending;
                } else {
                  let group = small!.groups.get(tile);
                  if (!group) {
                    group = root.createBindGroup(smallPlacementLayout, {
                      image: tile,
                      sampler,
                      mixing,
                      placement: small!.buffer
                    });
                    small!.groups.set(tile, group);
                  }
                  smallPipeline.with(pass).with(group).draw(6);
                }
                pendingSources.add(tile);
                populated = true;
              }
            if (direct && options.commands) {
              pass?.end();
              pass = undefined;
            } else flush();
          } catch (error) {
            // Close the pass on failure. Owned commands are discarded; a borrowed
            // batch may submit scratch-only writes during owner cleanup. No patch escapes.
            pass?.end();
            if (placements && (!direct || !options.commands)) placements.pending = undefined;
            throw error;
          }
          // An empty capture must not expose pixels left by the preceding dab.
          if (!populated) {
            commands
              .encoder()
              .beginRenderPass({
                colorAttachments: [{ view: targetView, loadOp: 'clear', storeOp: 'store' }]
              })
              .end();
            if (!direct || !options.commands) commands.flush();
          }
          if (direct) continue;
          layerParams.write(
            d.vec4f(
              options.allLayers ? layer.opacity : 1,
              options.allLayers ? ['normal', 'multiply', 'screen', 'overlay', 'linear'].indexOf(layer.blend) : 0,
              0,
              options.allLayers && options.linearBlending ? 1 : 0
            )
          );
          const compositeEncoder = root.device.createCommandEncoder();
          const compositePass = compositeEncoder.beginRenderPass({
            colorAttachments: [{ view: output === patch.a ? patch.aView : patch.bView!, loadOp: 'clear', storeOp: 'store' }]
          });
          composite
            .with(compositePass)
            .with(
              // Pickup composites layers without clipping; `clip` is unused.
              root.createBindGroup(compositeLayout, { base: result, layer: patch.layer!, clip: patch.layer!, settings: layerParams })
            )
            .draw(3);
          compositePass.end();
          root.device.queue.submit([compositeEncoder.finish()]);
          const previous = result;
          result = output!;
          output = previous;
        }
        return { texture: result, region: { ...region }, width: plan.width, height: plan.height };
      } finally {
        busy = false;
      }
    },
    /** Persistent memory stays bounded independently of canvas area and document tile count. */
    bytes: () =>
      scratchBytes +
      slots.reduce((bytes, slot) => bytes + (slot ? slot.capacity * 16 : 0), 0) +
      smallSlots.reduce((bytes, slot) => bytes + (slot ? 16 : 0), 0),
    destroy() {
      if (disposed) return;
      disposed = true;
      for (const slot of slots) slot?.pending?.commands.flush();
      for (const entry of scratchPool.values()) {
        entry.destroy();
      }
      scratchPool.clear();
      scratchBytes = 0;
      mixing.destroy();
      for (const slot of slots) {
        slot?.buffer.destroy();
      }
      for (const slot of smallSlots) slot?.buffer.destroy();
      layerParams.destroy();
    }
  };

  /** Reuses a size-keyed scratch pool so size-jittered strokes avoid per-dab flushes and texture churn. */
  function acquireScratch(
    width: number,
    height: number,
    needsComposite: boolean,
    commands?: ReturnType<typeof commandBatch>
  ) {
    const key = `${width}x${height}`;
    let entry = scratchPool.get(key);
    if (entry) {
      scratchPool.delete(key);
      scratchPool.set(key, entry);
      if (needsComposite) {
        scratchBytes += entry.ensureComposite();
      }
    } else {
      entry = createScratch(root, width, height, needsComposite);
      scratchPool.set(key, entry);
      scratchBytes += entry.bytes;
    }

    if (scratchPool.size > 1 && (scratchPool.size > maxScratchEntries || scratchBytes > maxScratchBytes)) {
      commands?.flush();
      for (const [evictKey, evicted] of scratchPool) {
        if (evictKey === key) {
          continue;
        }

        if (scratchPool.size <= maxScratchEntries && scratchBytes <= maxScratchBytes) {
          break;
        }

        scratchPool.delete(evictKey);
        scratchBytes -= evicted.bytes;
        evicted.destroy();
      }
    }

    return entry;
  }

  /** Submit pending readers before recycling or growing a placement buffer. No open pass exists here. */
  function reservePlacements(region: PickupRegion, plan: ReturnType<typeof planCanvasPickup>) {
    const index = nextSlot++ % slots.length;
    let slot = slots[index];
    if (slot?.pending && slot.pending.commands.version === slot.pending.version) slot.pending.commands.flush();
    const count = (plan.maxX - plan.minX + 1) * (plan.maxY - plan.minY + 1);
    if (!slot || slot.capacity < count) {
      slot?.buffer.destroy();
      slot = slots[index] = createPlacements(2 ** Math.ceil(Math.log2(count)));
    }
    let offset = 0;
    for (let y = plan.minY; y <= plan.maxY; y++)
      for (let x = plan.minX; x <= plan.maxX; x++) {
        // CPU subtraction preserves local precision at large document coordinates.
        slot.data[offset++] = (x * 256 - region.x) / region.width;
        slot.data[offset++] = (y * 256 - region.y) / region.height;
        slot.data[offset++] = 256 / region.width;
        slot.data[offset++] = 256 / region.height;
      }
    root.device.queue.writeBuffer(root.unwrap(slot.buffer), 0, slot.data, 0, count * 4);
    return slot;
  }

  function createSmallPlacement() {
    const buffer = root.createBuffer(d.vec4f).$usage('uniform');
    return {
      buffer,
      groups: new WeakMap<TgpuTexture, ReturnType<typeof root.createBindGroup<typeof smallPlacementLayout.entries>>>()
    };
  }

  function createPlacements(capacity: number) {
    return {
      capacity,
      buffer: root.createBuffer(d.arrayOf(d.vec4f, capacity)).$usage('vertex'),
      data: new Float32Array(capacity * 4),
      pending: undefined as { commands: ReturnType<typeof commandBatch>; version: number } | undefined
    };
  }
}

const maxScratchEntries = 8;
const maxScratchBytes = 16 * 1024 * 1024;

function createScratch(root: TgpuRoot, width: number, height: number, withComposite: boolean) {
  const texture = () => root.createTexture({ size: [width, height], format: 'rgba8unorm' }).$usage('sampled', 'render');
  const a = texture();
  const aView = root.unwrap(a).createView();
  let b: ReturnType<typeof texture> | undefined;
  let bView: GPUTextureView | undefined;
  let layer: ReturnType<typeof texture> | undefined;
  let layerView: GPUTextureView | undefined;
  const planeBytes = width * height * 4;

  const entry = {
    width,
    height,
    bytes: planeBytes,
    a,
    aView,
    get b() {
      return b;
    },
    get bView() {
      return bView;
    },
    get layer() {
      return layer;
    },
    get layerView() {
      return layerView;
    },
    ensureComposite() {
      if (b && layer) {
        return 0;
      }

      b = texture();
      bView = root.unwrap(b).createView();
      layer = texture();
      layerView = root.unwrap(layer).createView();
      const added = planeBytes * 2;
      entry.bytes += added;
      return added;
    },
    destroy() {
      a.destroy();
      b?.destroy();
      layer?.destroy();
    }
  };
  if (withComposite) {
    entry.ensureComposite();
  }

  return entry;
}

function clear(root: TgpuRoot, view: GPUTextureView) {
  const encoder = root.device.createCommandEncoder();
  encoder
    .beginRenderPass({
      colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }]
    })
    .end();
  root.device.queue.submit([encoder.finish()]);
}
const placementLayout = tgpu.vertexLayout(d.arrayOf(d.vec4f), 'instance');
const smallPlacementLayout = tgpu.bindGroupLayout({
  placement: { uniform: d.vec4f },
  image: { texture: d.texture2d() },
  sampler: { sampler: 'filtering' },
  mixing: { uniform: d.u32 }
});
const tileLayout = tgpu.bindGroupLayout({
  image: { texture: d.texture2d() },
  sampler: { sampler: 'filtering' },
  mixing: { uniform: d.u32 }
});
const tileVertex = tgpu.vertexFn({
  in: { index: d.builtin.vertexIndex, placement: d.vec4f },
  out: { position: d.builtin.position, uv: d.vec2f }
})((input) => {
  'use gpu';
  return placeTile(input.index, input.placement);
});
const smallTileVertex = tgpu.vertexFn({
  in: { index: d.builtin.vertexIndex },
  out: { position: d.builtin.position, uv: d.vec2f }
})((input) => {
  'use gpu';
  return placeTile(input.index, smallPlacementLayout.$.placement);
});
function placeTile(index: number, placement: d.v4f) {
  'use gpu';
  const corners = d.arrayOf(
    d.vec2f,
    6
  )([d.vec2f(0, 0), d.vec2f(1, 0), d.vec2f(0, 1), d.vec2f(0, 1), d.vec2f(1, 0), d.vec2f(1, 1)]);
  const uv = corners[index]!;
  const position = std.add(placement.xy, std.mul(uv, placement.zw));
  return { position: d.vec4f(position.x * 2 - 1, 1 - position.y * 2, 0, 1), uv };
}
const tileFragment = tgpu.fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })((input) => {
  'use gpu';
  if (tileLayout.$.mixing === pickupSampling.linear)
    return sampleMixing(tileLayout.$.image, tileLayout.$.sampler, input.uv, true);
  if (tileLayout.$.mixing === pickupSampling.levelZero)
    return std.textureSampleLevel(tileLayout.$.image, tileLayout.$.sampler, input.uv, 0);
  return std.textureSample(tileLayout.$.image, tileLayout.$.sampler, input.uv);
});

const smallTileFragment = tgpu.fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })((input) => {
  'use gpu';
  if (smallPlacementLayout.$.mixing === pickupSampling.linear)
    return sampleMixing(smallPlacementLayout.$.image, smallPlacementLayout.$.sampler, input.uv, true);
  if (smallPlacementLayout.$.mixing === pickupSampling.levelZero)
    return std.textureSampleLevel(smallPlacementLayout.$.image, smallPlacementLayout.$.sampler, input.uv, 0);
  return std.textureSample(smallPlacementLayout.$.image, smallPlacementLayout.$.sampler, input.uv);
});

/** How pickup reads source tiles: hardware-filtered mips, level zero only, or level zero decoded to linear light. */
const pickupSampling = { mipmapped: 0, linear: 1, levelZero: 2 } as const;

/** Layer properties needed to composite captured tiles. Tile storage remains owned by the host. */
export type PickupLayer = { visible: boolean; opacity: number; blend: string };

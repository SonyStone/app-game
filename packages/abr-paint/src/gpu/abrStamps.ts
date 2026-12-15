import type { ColorMixing } from '@app-game/abr-brush/effects';
import { blendModeId } from '@app-game/abr-brush/effects';
import type { BrushFormValues } from '@app-game/abr-brush/form';
import { createMaskCoveragePipeline } from '@app-game/abr-brush/maskAccumulationGpu';
import { maskRasterRects, paintbrushMaskMode, type MaskRasterRect } from '@app-game/abr-brush/maskRaster';
import { createMaskRasterGpu, createSampledMaskPipelines } from '@app-game/abr-brush/maskRasterGpu';
import { paintModes } from '@app-game/abr-brush/paintBlend';
import type { createPatternRasterGpu } from '@app-game/abr-brush/patternRasterGpu';
import { usesPencilCoverage } from '@app-game/abr-brush/pencil';
import type { createTipRasterGpu } from '@app-game/abr-brush/tipRasterGpu';
import { d, type TgpuRoot, type TgpuTexture } from 'typegpu';
import type { Dab } from '../input';
import type { BrushResource } from '../resources';
import {
  abrStampLayout,
  compositeLayout,
  computedMaskByte,
  PlanRow,
  planRowLayout,
  TracedQuad,
  tracedQuadLayout,
  createAbrPipelines,
  extraLane,
  flagsLane,
  maskAccumulation,
  originLane,
  Params,
  paramsOffsets,
  PickupParams,
  pickupFlagsLane,
  pickupMode,
  pickupOffsets,
  sampledMaskByte,
  Stamp,
  stampLayout,
  stampStorageLayout,
  textureLane,
  toneLane
} from './abrShaders';
import { createAbrPresetSources } from './abrPresetSources';
import { createAbrTextureCache, type CoverageTexture } from './abrTextureCache';
import { adaptivePaintBatchSize } from './brushBatchSize';
import type { createCanvasPickup } from './canvasPickup';
import type { commandBatch } from './commandBatch';
import { abrCoveragePlan, createAbrCoverage } from './coverage';
import type { createMixerWells } from './mixerWells';
import { createPbTileCompute } from './pbTileCompute';

export { abrStampLayout } from './abrShaders';

/** Immutable preset resources pinned by the brush session. */
export type AbrRasterSettings<Layer = unknown> = {
  /** Effective footprint. paint-round-v1 uses analytic round instances and r16float transmittance. */
  coverage?: 'photoshop-v1' | 'paint-round-v1';
  /** Selected immutable document state; restoration interpolates premultiplied pixels by accumulated coverage. */
  historySource?: Layer;
  values: BrushFormValues;
  /** Required for PSD/ABR coverage. Analytic round strokes have no tip texture. */
  tip?: BrushResource;
  pattern?: BrushResource;
  dual?: BrushResource;
  /** Scales the secondary tip relative to the edited primary diameter. */
  size: number;
  mixing: ColorMixing;
  /** Keeps the layer's alpha: paint changes only the color of pixels that are not transparent. */
  alphaLock?: boolean;
  /** Global factor applied after mask composition. Defaults to 1 for stamps carrying tool opacity. */
  compositeOpacity?: number;
  /** Opt-in approximate GPU tip filtering and batched blending. Zero enables approximation at full source resolution; positive bias selects coarser source mips unless nonlinear texture effects require detail.
   * Pixels are final; no detailed replay. Only ordinary sampled Paintbrush strokes may supply this.
   */
  tipLodBias?: number;
  blendMode?: string;
  /** Canvas-dependent tools receive the current document layers without owning them. */
  smudge?: {
    strength: number;
    fingerPainting: boolean;
    allLayers: boolean;
    layers: readonly Layer[];
    /** Pickup resolution relative to document pixels; omission preserves the detailed path. */
    pickupScale?: number;
  };
  /** Blur/Sharpen modify captured pixels at document resolution; percentages are normalized. */
  filter?: { sharpen: boolean; protectDetail: boolean; strength: number; allLayers: boolean; layers: readonly Layer[] };
  /** A preset's reservoir persists across gestures; all percentages here are normalized to 0..1. */
  mixer?: {
    /** Optional LOD pickup budget; reservoir ownership and dosing remain unchanged. */
    pickupScale?: number;
    key: string;
    wet: number;
    load: number;
    mix: number;
    autoFill: boolean;
    autoClean: boolean;
    allLayers: boolean;
    layers: readonly Layer[];
  };
};

/** Device-owned ABR rasterizer. Tile scratch is allocated lazily and participates in Paint's eviction.
 * The primary color, flow/opacity ceiling and secondary coverage remain separate until compositing.
 */
export function createAbrStamps(root: TgpuRoot, batchSampledMasks = true) {
  // CPU staging is shared; queue writes copy its bytes immediately. GPU uniforms
  // remain tile-owned so pending draws retain their existing submission lifetime.
  const paramsData = new Float32Array(d.sizeOf(Params) / 4);
  const paramsIntegers = new Uint32Array(paramsData.buffer);
  const pickupData = new Float32Array(d.sizeOf(PickupParams) / 4);
  const directStamps = Array.from({ length: 8 }, () => createDirectStamp(root));
  let nextDirectStamp = 0;
  const pipelines = createAbrPipelines(root);
  let maskPipelines: ReturnType<typeof createSampledMaskPipelines> | undefined;
  let computedCoveragePipeline: ReturnType<typeof createMaskCoveragePipeline> | undefined;
  let maskRaster: ReturnType<typeof createMaskRasterGpu> | undefined;
  let pbCompute: ReturnType<typeof createPbTileCompute> | undefined;
  let strokeStampSeq = 0;
  let dabSeqs = new WeakMap<Dab, number>();
  const sources = createAbrPresetSources(root);
  const textures = createAbrTextureCache(root);
  /** Shared tile-coordinate LRU of rasterized texture patterns across all scratch tiles and compute retouch. */
  const patternCache = new Map<string, PatternRegion>();
  let patternCacheSource: symbol | undefined;
  let patternCacheScale = 0;
  let patternCacheBytes = 0;
  let pendingPlanBytes = 0;
  let pendingPatternBytes = 0;
  let pendingMaskBytes = 0;
  /** Tips prepared by beginPaint for every tile of the current paint call. */
  let sharedTips: ReturnType<typeof prepareTips> | undefined;
  let sharedSecondaryTips: ReturnType<typeof prepareSecondaryTips> | undefined;
  let planRowData = new Int32Array(0);
  let quadData = new Float32Array(0);
  let settings: PreparedSettings | undefined;
  let tip: CoverageTexture | undefined;
  let dual: CoverageTexture | undefined;
  // Fixed-color masks survive tile eviction independently of tile-local uniforms.
  let maskColor = { x: 0, y: 0, z: 0 };
  let bindings = new WeakMap<AbrTile, ReturnType<typeof createBindings>>();
  // Per-draw scratch. Queue writes and mask batches consume these before draw() returns.
  const ordered: Dab[] = [];
  let stampData = new Float32Array(0);
  const recordRects: MaskRasterRect[] = [];
  const recordIndices: number[] = [];

  return {
    /** Resolve the common sampled paintbrush paths before contact. No preset, tile or queue submission is needed. */
    warmSampledBrush() {
      root.unwrap(pipelines.tracedPrimary);
      root.unwrap(pipelines.composite);
      root.unwrap(sources.patternPipeline());
      if (batchSampledMasks) {
        (pbCompute ??= createPbTileCompute(root)).warm();
      } else {
        maskPipelines ??= createSampledMaskPipelines(root, sampledMaskByte);
        for (const stage of Object.values(maskPipelines)) {
          root.unwrap(stage);
        }
      }
    },
    /** Selects the preset for the next stroke. Budgets and device limits are validated before any
     * cached source or texture is replaced, so a rejected preset leaves the previous one intact.
     * If a GPU allocation or upload fails afterwards, every cached resource is released and the
     * rasterizer is left unprepared; call prepare again before drawing.
     * Document layers and history are never retained past this call.
     */
    prepare(value: AbrRasterSettings) {
      if (!value.tip) {
        throw new Error('Photoshop coverage needs a primary tip.');
      }

      const required = value.dual ? [value.tip, value.dual] : [value.tip];
      const plan = sources.plan(value, required);
      textures.validate(required, plan.bytes);

      try {
        sources.apply(plan);
        const [primary, secondary] = textures.acquire(required, sources.bytes());
        tip = primary;
        dual = secondary ?? primary;
      } catch (error) {
        reset();
        throw error;
      }

      writeParams(value);
      settings = {
        values: value.values,
        tipLodBias: value.tipLodBias,
        blendMode: value.blendMode,
        pattern: !!value.pattern,
        dual: !!value.dual,
        smudge: !!value.smudge,
        mixer: !!value.mixer,
        tipSize: { width: value.tip.width, height: value.tip.height },
        tipLevels: Math.floor(Math.log2(Math.max(1, value.tip.width, value.tip.height))) + 1,
        dualLevels: value.dual ? Math.floor(Math.log2(Math.max(1, value.dual.width, value.dual.height))) + 1 : 0
      };
      maskColor = { x: 0, y: 0, z: 0 };
      strokeStampSeq = 0;
      dabSeqs = new WeakMap();
      bindings = new WeakMap();
    },
    /** Document pixels per persistent mask pixel, fixed for the current stroke. */
    rasterScale: () => paramsData[paramsOffsets.rasterScale]!,
    /** Bounds progress batches by raster cost. Tiny tips amortize GPU setup; large tips present more often. */
    paintBatchSize(dabs: readonly Dab[]) {
      if (settings?.tipLodBias !== undefined) {
        return adaptivePaintBatchSize(dabs, paramsData[paramsOffsets.rasterScale]!);
      }

      if (!batchSampledMasks || !settings || !paintbrushMaskMode(settings.values)) {
        return 32;
      }

      // Single-pass tile compute holds paint in registers without intermediate scratch, so full batches fit at any size.
      return sampledMaskBatchLimit;
    },
    /** Prepares the sampled tips of one paint call once, so every tile it touches shares their upload.
     * Pair with endPaint after the last tile is encoded. Draws outside such a pair prepare their own tips.
     */
    beginPaint(dabs: readonly Dab[]) {
      if (!settings) {
        return;
      }

      for (const dab of dabs) {
        if (!dab.abr?.secondary && !dabSeqs.has(dab)) {
          dabSeqs.set(dab, strokeStampSeq++);
        }
      }

      const secondaryTips = sources.hasSecondary ? sampledTipsOf(dabs, true) : undefined;
      if (secondaryTips?.length) {
        const secondaryDabs = dabs.filter((dab) => dab.abr?.secondary);
        const preparedAffine =
          batchSampledMasks &&
          (pbCompute ??= createPbTileCompute(root)).prepareSecondarySampled(secondaryDabs, settings.dualLevels);
        if (!preparedAffine) {
          sharedSecondaryTips = prepareSecondaryTips(sources.secondary!, secondaryTips);
        }
      }

      if (!batchSampledMasks || settings.tipLodBias !== undefined || !paintbrushMaskMode(settings.values)) {
        return;
      }

      const primaryDabs = dabs.filter((dab) => !dab.abr?.secondary);
      if (!primaryDabs.length) {
        return;
      }

      if (sources.hasSampled) {
        const tips = sampledTipsOf(primaryDabs, false);
        if (tips?.length) {
          const preparedAffine = (pbCompute ??= createPbTileCompute(root)).preparePrimarySampled(
            primaryDabs,
            settings.tipLevels,
            dabSeqs
          );
          if (!preparedAffine) {
            sharedTips = prepareTips(sources.sampled!, tips);
          }
        }
      } else {
        (pbCompute ??= createPbTileCompute(root)).preparePrimaryComputed(primaryDabs, dabSeqs);
      }
    },
    /** Releases the tips shared since beginPaint once `commands`, which must hold every draw using them, is submitted. */
    endPaint(commands: ReturnType<typeof commandBatch>) {
      for (const shared of [sharedTips, sharedSecondaryTips]) {
        if (shared) {
          commands.encoder();
          retainPlans(commands, shared.plans);
        }
      }

      sharedTips = undefined;
      sharedSecondaryTips = undefined;
      pbCompute?.clearPrepared();
    },
    /** Only persistent masks used by this preset need eviction snapshots. */
    coveragePlan: (transient: boolean) => abrCoveragePlan({
      transient,
      scale: paramsData[paramsOffsets.rasterScale]!,
      mask: !settings || settings.tipLodBias !== undefined || paintbrushMaskMode(settings.values) === maskAccumulation.stamp,
      dual: !!settings?.values.useDualBrush && !!settings.dual
    }),
    /** Creates device scratch without owning the base or mask supplied by the tile cache. */
    createTile: (base: Texture, mask: Texture, capacity: number) => createAbrTile(root, base, mask, capacity),
    /** Prepare before opening a caller-owned render pass for direct drawing. */
    prepareTile,
    /** Ensures the current preset's texture pattern for tile `(tx, ty)` is rasterized in the shared LRU cache. */
    ensurePattern: (commands: ReturnType<typeof commandBatch>, tx: number, ty: number) =>
      ensurePatternRegion(commands, tx, ty)?.region,
    /** Current primary tip texture and sampler for compute retouch paths. */
    primaryTip: () => (tip ? { texture: tip, sampler: pipelines.sampler } : undefined),
    /** One primary Smudge or Mixer stamp can composite directly unless its coverage needs a secondary mask. */
    canDrawDirect: () =>
      !!(settings?.smudge || settings?.mixer) && !settings.values.useWetEdges &&
      !(settings.values.useDualBrush && settings.dual),
    /** Shared-area deposition currently excludes effects whose coordinates or masks are tile-local. */
    canBatchDirect: () => !!settings?.smudge && !settings.values.useWetEdges &&
      !(settings.values.useDualBrush && settings.dual) && !settings.values.useNoise &&
      !(settings.values.useTexture && settings.pattern) && settings.blendMode !== 'Dslv',
    /** Upload one primary dab for all its tiles. Encode its draws before preparing
     * another dab. Slots submit pending readers before their bytes are recycled.
     * The vertex shader reads tile placement from the pickup uniform's spare bytes.
     */
    prepareDirect(dab: Dab) {
      if (!dab.abr || dab.abr.secondary) {
        throw new Error('Direct Smudge requires one primary ABR dab.');
      }

      const slot = directStamps[nextDirectStamp++ % directStamps.length]!;
      if (slot.batch && slot.batch.version === slot.version) {
        slot.batch.flush();
      }

      root.device.queue.writeBuffer(root.unwrap(slot.buffer), 0, dab.abr.data);
      return slot;
    },
    /** All writes are tile-local; uniforms carry world origin for a continuous pattern across seams.
     * A destination bypasses coverage scratch: requires canDrawDirect(), one primary dab,
     * prepareTile() before opening the pass, a refreshed base inside its scissor,
     * and caller-owned pass.end().
     */
    draw(
      tile: AbrTile,
      commands: ReturnType<typeof commandBatch>,
      dabs: readonly Dab[],
      tx: number,
      ty: number,
      destination?: { pass: GPURenderPassEncoder; pickup: AbrPickup; stamps?: ReturnType<typeof createDirectStamp> }
    ) {
      if (!destination) {
        prepareTile(tile, commands, tx, ty);
      }

      // Open the encoder up front: flush() skips afterSubmit releases when no encoder exists.
      commands.encoder();
      const binding = bindingsFor(tile);
      writeTileParams(tile, binding, dabs, tx, ty);

      if (destination?.stamps) {
        pipelines.sharedDirect.with(destination.pass).with(binding.primary)
          .with(pickupBinding(tile, destination.pickup, dabs[0]!.x - tx * 256, dabs[0]!.y - ty * 256))
          .with(abrStampLayout, destination.stamps.buffer).draw(6);
        destination.stamps.batch = commands;
        destination.stamps.version = commands.version;
        return;
      }

      const secondCount = orderDabs(dabs);
      let stampsUploaded = false;
      const ensureStamps = () => {
        if (!stampsUploaded) {
          uploadStamps(tile, tx, ty);
          stampsUploaded = true;
        }
      };

      if (destination) {
        ensureStamps();
        pipelines.direct
          .with(destination.pass)
          .with(binding.primary)
          .with(pickupBinding(tile, destination.pickup))
          .with(abrStampLayout, tile.stamps)
          .draw(6, ordered.length);
        return;
      }

      if (secondCount) {
        drawSecondary(tile, commands, binding, secondCount, tx, ty, ensureStamps);
      }

      if (ordered.length === secondCount) {
        return;
      }

      const maskMode = settings!.tipLodBias !== undefined ? maskAccumulation.stamp : paintbrushMaskMode(settings!.values);
      if (maskMode) {
        drawMasked(tile, commands, binding, maskMode, secondCount, tx, ty, ensureStamps);
      } else {
        ensureStamps();
        drawPrimary(tile, commands, binding, secondCount, tx, ty);
      }
    },
    composite(tile: AbrTile, pass: GPURenderPassEncoder, pickup?: AbrPickup) {
      pipelines.composite.with(pass).with(pickupBinding(tile, pickup)).draw(3);
    },
    stats: () => ({
      uploads: textures.uploads,
      textures: textures.size,
      sampledPlanRows: sources.planRows(),
      pendingTipPlanBytes: pendingPlanBytes,
      pendingPatternBytes,
      pendingMaskBytes,
      bytes: directStamps.length * d.sizeOf(Stamp) + textures.bytes() + (maskRaster?.bytes ?? 0) +
        (pbCompute?.bytes() ?? 0) + sources.bytes() + sources.pooledBytes() + patternCacheBytes +
        pendingPlanBytes + pendingPatternBytes + pendingMaskBytes
    }),
    destroy() {
      for (const slot of directStamps) {
        slot.buffer.destroy();
      }

      clearPatternCache();
      maskRaster?.destroy();
      pbCompute?.destroy();
      pbCompute = undefined;
      reset();
    }
  };

  /** Releases every preset source and texture and forgets the prepared preset. */
  function reset() {
    clearPatternCache();
    sources.destroy();
    textures.destroy();
    settings = undefined;
    tip = undefined;
    dual = undefined;
    bindings = new WeakMap();
  }

  /** Stages preset-wide uniforms; tile origin and mask color are written per tile in writeTileParams. */
  function writeParams(value: AbrRasterSettings) {
    const v = value.values;
    const origin = paramsOffsets.origin, texture = paramsOffsets.texture, tone = paramsOffsets.tone;
    const flags = paramsOffsets.flags, extra = paramsOffsets.extra;
    paramsData[origin + originLane.x] = 0;
    paramsData[origin + originLane.y] = 0;
    paramsData[origin + originLane.alphaLock] = Number(value.alphaLock ?? false);
    paramsData[origin + originLane.linearMixing] = Number(value.mixing === 'linear');
    paramsData[texture + textureLane.width] = value.pattern?.width ?? 1;
    paramsData[texture + textureLane.height] = value.pattern?.height ?? 1;
    paramsData[texture + textureLane.scale] = v.texture.scale / 100;
    paramsData[texture + textureLane.mode] = blendModeId(v.texture.mode);
    paramsData[tone + toneLane.invert] = Number(v.texture.invert);
    paramsData[tone + toneLane.brightness] = v.texture.brightness;
    paramsData[tone + toneLane.contrast] = v.texture.contrast;
    paramsData[tone + toneLane.pencil] = Number(usesPencilCoverage(v.tool));
    paramsData[flags + flagsLane.texture] = Number(!!(v.useTexture && value.pattern));
    paramsData[flags + flagsLane.textureEachTip] = Number(v.texture.eachTip);
    paramsData[flags + flagsLane.dual] = Number(!!(v.useDualBrush && value.dual));
    paramsData[flags + flagsLane.noise] = Number(v.useNoise);
    paramsData[extra + extraLane.depth] = v.texture.depth / 100;
    paramsData[extra + extraLane.dualMode] = blendModeId(v.dualBrush.mode);
    paramsData[extra + extraLane.wetEdges] = Number(v.useWetEdges);
    paramsData[extra + extraLane.blendMode] = Math.max(0, paintModes.findIndex((mode) => mode === (value.blendMode ?? 'Nrml')));
    paramsData[paramsOffsets.compositeOpacity] = value.compositeOpacity ?? 1;
    paramsData[paramsOffsets.tipLodBias] = value.tipLodBias ?? 0;
    paramsData[paramsOffsets.rasterScale] = 2 ** Math.min(3, value.tipLodBias ?? 0);
    paramsIntegers[paramsOffsets.maskAccumulation] =
      value.tipLodBias !== undefined ? maskAccumulation.approximate : paintbrushMaskMode(v);
  }

  /** Rewrites a tile's uniforms only when its world origin or fixed mask color changed. */
  function writeTileParams(tile: AbrTile, binding: ReturnType<typeof createBindings>, dabs: readonly Dab[], tx: number, ty: number) {
    const colorData = dabs.find((dab) => !dab.abr?.secondary)?.abr?.data;
    if (colorData) {
      maskColor = { x: colorData[12]!, y: colorData[13]!, z: colorData[14]! };
    }

    const color = maskColor;
    if (binding.originX === tx && binding.originY === ty &&
        color.x === binding.color.x && color.y === binding.color.y && color.z === binding.color.z) {
      return;
    }

    paramsData[paramsOffsets.origin + originLane.x] = (tx * 256) % 65536;
    paramsData[paramsOffsets.origin + originLane.y] = (ty * 256) % 65536;
    paramsData[paramsOffsets.maskColor] = color.x;
    paramsData[paramsOffsets.maskColor + 1] = color.y;
    paramsData[paramsOffsets.maskColor + 2] = color.z;
    paramsData[paramsOffsets.maskColor + 3] = 1;
    tile.params.write(paramsData.buffer);
    binding.color = color;
    binding.originX = tx;
    binding.originY = ty;
  }

  /** Orders secondary dabs first into the shared scratch. Returns the number of leading secondary dabs. */
  function orderDabs(dabs: readonly Dab[]) {
    ordered.length = 0;
    for (const dab of dabs) {
      if (!dab.abr) {
        throw new Error('ABR rasterizer requires ABR stamp attributes.');
      }

      if (dab.abr.secondary) {
        ordered.push(dab);
      }
    }

    const secondCount = ordered.length;
    for (const dab of dabs) {
      if (!dab.abr!.secondary) {
        ordered.push(dab);
      }
    }

    return secondCount;
  }

  /** Uploads `ordered` stamps tile-relative into `tile.stamps` for render-pass or legacy mask consumers. */
  function uploadStamps(tile: AbrTile, tx: number, ty: number) {
    const floats = ordered.length * 16;
    if (stampData.length < floats) {
      stampData = new Float32Array(Math.max(floats, stampData.length * 2));
    }

    for (let i = 0; i < ordered.length; i++) {
      const dab = ordered[i]!;
      stampData.set(dab.abr!.data, i * 16);
      stampData[i * 16] = dab.x - tx * 256;
      stampData[i * 16 + 1] = dab.y - ty * 256;
    }

    root.device.queue.writeBuffer(root.unwrap(tile.stamps), 0, stampData, 0, floats);
  }

  /** Accumulates the leading secondary dabs into the tile's dual mask, using single-pass affine compute when eligible. */
  function drawSecondary(
    tile: AbrTile,
    commands: ReturnType<typeof commandBatch>,
    binding: ReturnType<typeof createBindings>,
    secondCount: number,
    tx: number,
    ty: number,
    ensureStamps: () => void
  ) {
    const secondaryDabs = ordered.slice(0, secondCount);
    if (batchSampledMasks && sources.hasSecondary && dual && secondaryDabs.every((dab) => dab.abr?.sampledTip)) {
      const ran = (pbCompute ??= createPbTileCompute(root)).drawSecondary(
        tile.dualMask,
        commands,
        secondaryDabs,
        tx,
        ty,
        dual,
        pipelines.sampler,
        settings!.dualLevels
      );
      if (ran) {
        return;
      }
    }

    const source = sources.secondary;

    const tips = source ? sampledTipsOf(secondaryDabs, true) : undefined;
    let prepared = tips?.length === secondCount ? sharedSecondaryTips : undefined;
    if (tips?.length === secondCount && (!prepared || !tips.every((tip) => prepared!.rows.has(tip)))) {
      prepared = prepareSecondaryTips(source!, tips);
      retainPlans(commands, prepared.plans);
    }

    const plans = prepared?.plans;
    let activeCount = 0;
    if (prepared) {
      // Each instance draws only its clipped tile rectangle, sharing one instanced draw call.
      if (planRowData.length < secondCount * 8) {
        planRowData = new Int32Array(Math.max(secondCount * 8, planRowData.length * 2));
      }

      for (let index = 0; index < secondCount; index++) {
        const tip = tips![index]!;
        const left = Math.max(0, tip.bounds.left - tx * 256);
        const top = Math.max(0, tip.bounds.top - ty * 256);
        const right = Math.min(256, tip.bounds.right - tx * 256);
        const bottom = Math.min(256, tip.bounds.bottom - ty * 256);
        if (right <= left || bottom <= top) {
          continue;
        }

        const row = prepared.rows.get(tip)!;
        const at = activeCount * 8;
        planRowData[at] = row.firstRow;
        planRowData[at + 1] = tx * 256 - row.x;
        planRowData[at + 2] = ty * 256 - row.y;
        planRowData[at + 3] = Math.round(ordered[index]!.abr!.data[15]! * 1024);
        planRowData[at + 4] = left;
        planRowData[at + 5] = top;
        planRowData[at + 6] = right;
        planRowData[at + 7] = bottom;
        activeCount++;
      }

      if (activeCount === 0) {
        return;
      }

      root.device.queue.writeBuffer(root.unwrap(tile.planRows), 0, planRowData, 0, activeCount * 8);
    } else {
      ensureStamps();
    }

    const pass = commands.encoder().beginRenderPass({
      colorAttachments: [{ view: tile.dualView, loadOp: 'load', storeOp: 'store' }]
    });
    if (plans) {
      pipelines.sampledSecondary.with(pass).with(plans.group).with(planRowLayout, tile.planRows).draw(6, activeCount);
    } else {
      pipelines.secondary.with(pass).with(binding.secondary).with(abrStampLayout, tile.stamps).draw(6, secondCount);
    }
    pass.end();
  }

  /** Accumulates primary dabs through single-pass compute (or the unbatched/perspective reference rasterizer). */
  function drawMasked(
    tile: AbrTile,
    commands: ReturnType<typeof commandBatch>,
    binding: ReturnType<typeof createBindings>,
    maskMode: 1 | 2,
    secondCount: number,
    tx: number,
    ty: number,
    ensureStamps: () => void
  ) {
    if (batchSampledMasks) {
      const primaryDabs = ordered.slice(secondCount);
      const sampledAll = sources.hasSampled && primaryDabs.every((dab) => dab.abr?.sampledTip);
      if (sampledAll || !sources.hasSampled) {
        const ran = (pbCompute ??= createPbTileCompute(root)).drawPrimary(
          tile.paint,
          binding.primary,
          commands,
          primaryDabs,
          maskMode,
          tx,
          ty,
          sampledAll
            ? {
                levelCount: settings!.tipLevels
              }
            : undefined,
          dabSeqs,
          strokeStampSeq
        );
        if (ran) {
          return;
        }
      }
    }

    const source = sources.sampled;

    ensureStamps();
    const encoder = commands.encoder();
    const geometry = source && ordered.every((dab) => dab.abr?.secondary || dab.abr?.sampledTip)
      ? ordered.map((dab) => dab.abr?.secondary ? undefined : dab.abr?.sampledTip)
      : undefined;
    recordRects.length = 0;
    recordIndices.length = 0;
    for (let index = secondCount; index < ordered.length; index++) {
      const bounds = geometry && ordered[index]!.abr?.sampledTip?.bounds;
      const rects = maskRasterRects(stampData, index * 16, 256, 256, bounds ? {
        left: bounds.left - tx * 256, right: bounds.right - tx * 256,
        top: bounds.top - ty * 256, bottom: bounds.bottom - ty * 256
      } : undefined);
      for (const rect of rects) {
        recordRects.push(rect);
        recordIndices.push(index);
      }
    }

    // Both sampled and computed stamps share coverage and accumulation dispatches when batched.
    if (batchSampledMasks && recordRects.length <= tile.capacity) {
      if (geometry && source) {
        const tips = geometry.slice(secondCount) as SampledTip[];
        let prepared = sharedTips;
        if (!prepared || !tips.every((tip) => prepared!.rows.has(tip))) {
          prepared = prepareTips(source, tips);
          retainPlans(commands, prepared.plans);
        }

        const { plans, rows } = prepared;
        const batch = maskBatchFor(tile, commands, maskMode, true);
        // The batch borrows recordRects until it is recorded below, within this draw.
        batch.write(recordRects, recordIndices.map((index) => {
          const row = rows.get(tips[index - secondCount]!)!;
          return {
            firstRow: row.firstRow,
            x: tx * 256 - row.x,
            y: ty * 256 - row.y,
            data: stampData,
            offset: index * 16 + 8
          };
        }));
        batch.recordBatch(encoder, root.unwrap(tile.paint), (pipeline) =>
          pipeline.with(binding.primary).with(plans.group));
        return;
      }

      if (!geometry) {
        const batch = maskBatchFor(tile, commands, maskMode, true);
        computedCoveragePipeline ??= createMaskCoveragePipeline(root, computedMaskByte);
        batch.write(recordRects, recordIndices.map((index) => ({
          firstRow: 0,
          x: index,
          y: 0,
          data: stampData,
          offset: index * 16 + 8
        })));
        batch.recordBatch(encoder, root.unwrap(tile.paint), (pipeline) =>
          pipeline.with(binding.primary).with(binding.stamps), computedCoveragePipeline);
        return;
      }
    }

    // Unbatched reference accumulates one stamp per dispatch.
    const plans = geometry && source
      ? source.gpu.prepare(geometry.map((tip) => tip ? source.planner.crop(tip, tx * 256, ty * 256, 256, 256) : emptyTilePlan))
      : undefined;
    if (plans) {
      retainPlans(commands, plans);
    }

    const batch = maskBatchFor(tile, commands, maskMode, false);
    // The batch borrows recordRects until its last record below, within this draw.
    batch.write(recordRects);
    for (let record = 0; record < recordRects.length; record++) {
      const rect = recordRects[record]!;
      const index = recordIndices[record]!;
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: maskRaster!.sourceView, clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store' }]
      });
      pass.setScissorRect(rect.x, rect.y, rect.width, rect.height);
      if (plans) {
        pipelines.sampledTip.with(pass).with(binding.primary).with(plans.group).with(abrStampLayout, tile.stamps)
          .draw(3, 1, 0, index);
      } else {
        pipelines.maskSource.with(pass).with(binding.primary).with(binding.stamps).draw(3, 1, 0, index);
      }
      pass.end();
      batch.record(encoder, record, root.unwrap(tile.paint));
    }
  }

  /** Uploads complete row plans for `tips` and maps each tip to its first uploaded row and document origin.
   * The caller keeps the plans until their readers are submitted.
   */
  function prepareTips(source: NonNullable<typeof sources.sampled>, tips: readonly SampledTip[]) {
    const affine = source.gpu.prepareAffine(tips);
    const complete = affine ? undefined : tips.map((tip) => source.planner.get(tip));
    const plans = affine ?? source.gpu.prepare(complete!.map((entry) => entry.plan));
    const rows = new Map<SampledTip, { firstRow: number; x: number; y: number }>();
    tips.forEach((tip, index) => {
      const origin = affine ? affine.origins[index]! : complete![index]!;
      rows.set(tip, { firstRow: plans.firstRows[index]!, x: origin.x, y: origin.y });
    });
    return { plans, rows };
  }

  /** Uploads complete row plans of secondary `tips`, mapped like prepareTips. Their consumer treats unwritten
   * pixels as zero coverage, so the affine packer's zero exterior is equivalent to the general planner's rows.
   */
  function prepareSecondaryTips(source: NonNullable<typeof sources.secondary>, tips: readonly SampledTip[]) {
    const affine = source.gpu.prepareAffine(tips, true);
    const complete = affine ? undefined : tips.map((tip) => source.planner.get(tip));
    const plans = affine ?? source.gpu.prepare(complete!.map((entry) => entry.plan));
    const rows = new Map<SampledTip, { firstRow: number; x: number; y: number }>();
    tips.forEach((tip, index) => {
      const origin = affine ? affine.origins[index]! : complete![index]!;
      rows.set(tip, { firstRow: plans.firstRows[index]!, x: origin.x, y: origin.y });
    });
    return { plans, rows };
  }

  /** The tile's mask batch for this mode, replacing one of another mode after its readers are submitted. */
  function maskBatchFor(tile: AbrTile, commands: ReturnType<typeof commandBatch>, mode: 1 | 2, direct: boolean) {
    const raster = (maskRaster ??= createMaskRasterGpu(root, 256, 256, maskPipelines ?? sampledMaskByte, maskCoverageEntries));
    if (tile.maskBatch?.mode !== mode || tile.maskBatch.direct !== direct) {
      retireMaskBatch(tile, commands);
      tile.maskBatch = raster.createBatch(tile.capacity, mode, direct);
    }

    return tile.maskBatch;
  }

  /** Blends primary dabs into paint and max-accumulated mask targets. */
  function drawPrimary(
    tile: AbrTile,
    commands: ReturnType<typeof commandBatch>,
    binding: ReturnType<typeof createBindings>,
    secondCount: number,
    tx: number,
    ty: number
  ) {
    const pass = commands.encoder().beginRenderPass({
      colorAttachments: [
        { view: tile.paintView, loadOp: 'load', storeOp: 'store' },
        { view: tile.maskView, loadOp: 'load', storeOp: 'store' }
      ]
    });
    // Keep persistent masks in the tile's top-left LOD region. Composite expands
    // that region into ordinary document pixels, including after tile eviction.
    const side = 256 / paramsData[paramsOffsets.rasterScale]!;
    pass.setViewport(0, 0, side, side, 0, 1);
    if (uploadTracedQuads(tile, secondCount, tx, ty)) {
      pipelines.tracedPrimary
        .with(pass)
        .with(binding.primary)
        .with(abrStampLayout, tile.stamps)
        .with(tracedQuadLayout, tile.quads)
        .draw(6, ordered.length - secondCount, 0, secondCount);
    } else {
      pipelines.primary
        .with(pass)
        .with(binding.primary)
        .with(abrStampLayout, tile.stamps)
        .draw(6, ordered.length - secondCount, 0, secondCount);
    }

    pass.end();
  }

  /** Uploads the traced tip quads of the primary dabs at their instance indices. Returns false, uploading nothing,
   * when a dab has no traced tip or a projected one; those keep the stamp's own rotated rectangle.
   */
  function uploadTracedQuads(tile: AbrTile, secondCount: number, tx: number, ty: number) {
    const floats = ordered.length * tracedQuadFloats;
    if (quadData.length < floats) {
      quadData = new Float32Array(Math.max(floats, quadData.length * 2));
    }

    const tip = settings!.tipSize;
    for (let index = secondCount; index < ordered.length; index++) {
      const quad = ordered[index]!.abr?.sampledTip?.quad;
      if (!quad || quad.length !== 4 || quad.some((vertex) => vertex[4] !== undefined)) {
        return false;
      }

      const first = quad[0]!, right = quad[1]!, opposite = quad[2]!, below = quad[3]!;
      const at = index * tracedQuadFloats;
      quadData[at] = (first[0]! + opposite[0]!) / 2 - tx * 256;
      quadData[at + 1] = (first[1]! + opposite[1]!) / 2 - ty * 256;
      quadData[at + 2] = (right[0]! - first[0]!) / 2;
      quadData[at + 3] = (right[1]! - first[1]!) / 2;
      quadData[at + 4] = (below[0]! - first[0]!) / 2;
      quadData[at + 5] = (below[1]! - first[1]!) / 2;
      // Source coordinates include a one-pixel margin on every side of the tip.
      quadData[at + 6] = (first[2]! - 0.5) / tip.width;
      quadData[at + 7] = (first[3]! - 0.5) / tip.height;
      quadData[at + 8] = (opposite[2]! - 0.5) / tip.width;
      quadData[at + 9] = (opposite[3]! - 0.5) / tip.height;
    }

    root.device.queue.writeBuffer(root.unwrap(tile.quads), secondCount * tracedQuadFloats * 4, quadData,
      secondCount * tracedQuadFloats, (ordered.length - secondCount) * tracedQuadFloats);
    return true;
  }

  /** Keeps compiled tip plans alive until their readers are submitted. */
  function retainPlans(commands: ReturnType<typeof commandBatch>, plans: { bytes: number; release(): void }) {
    pendingPlanBytes += plans.bytes;
    commands.afterSubmit(() => {
      plans.release();
      pendingPlanBytes -= plans.bytes;
    });
  }

  /** A replaced mask batch may still be read by encoded work; destroy it after submission. */
  function retireMaskBatch(tile: AbrTile, commands: ReturnType<typeof commandBatch>) {
    const old = tile.maskBatch;
    if (!old) {
      return;
    }

    tile.maskBatch = undefined;
    pendingMaskBytes += old.bytes;
    commands.afterSubmit(() => {
      old.destroy();
      pendingMaskBytes -= old.bytes;
    });
  }

  function prepareTile(tile: AbrTile, commands: ReturnType<typeof commandBatch>, tx: number, ty: number) {
    if (pendingPlanBytes >= 8 * 1024 * 1024) {
      commands.flush();
    }

    preparePattern(tile, commands, tx, ty);
  }

  /**
   * Points `tile.pattern` at the shared cached pattern region for tile (`tx`, `ty`), rasterizing it once across all
   * scratch tiles and compute retouch consumers. Evicted entries are destroyed only after their commands submit.
   */
  function preparePattern(tile: AbrTile, commands: ReturnType<typeof commandBatch>, tx: number, ty: number) {
    tile.pattern = ensurePatternRegion(commands, tx, ty);
  }

  /** Returns the shared cached pattern region for tile (`tx`, `ty`), or undefined when no pattern is active. */
  function ensurePatternRegion(commands: ReturnType<typeof commandBatch>, tx: number, ty: number) {
    const pattern = sources.pattern;
    if (!pattern || !settings) {
      if (patternCache.size) {
        clearPatternCache(commands);
      }

      return undefined;
    }

    const scale = settings.values.texture.scale / 100;
    if (patternCacheSource !== pattern.key || patternCacheScale !== scale) {
      clearPatternCache(commands);
      patternCacheSource = pattern.key;
      patternCacheScale = scale;
    }

    const key = `${tx},${ty}`;
    const existing = patternCache.get(key);
    if (existing) {
      patternCache.delete(key);
      patternCache.set(key, existing);
      return existing;
    }

    const region = pattern.gpu.createRegion(256, 256);
    const batch = pattern.gpu.record(commands.encoder(), region, scale, { x: tx * 256, y: ty * 256, width: 256, height: 256 });
    commands.afterSubmit(() => batch.destroy());
    const entry: PatternRegion = { region, source: pattern.key, tx, ty, scale };
    patternCache.set(key, entry);
    patternCacheBytes += region.bytes;

    while (patternCache.size > maxPatternRegions) {
      const oldestKey = patternCache.keys().next().value!;
      const oldest = patternCache.get(oldestKey)!;
      patternCache.delete(oldestKey);
      patternCacheBytes -= oldest.region.bytes;
      retirePatternRegion(oldest.region, commands);
    }

    return entry;
  }

  /** Retires all shared pattern regions immediately or after `commands` submits. */
  function clearPatternCache(commands?: ReturnType<typeof commandBatch>) {
    if (!patternCache.size) {
      patternCacheSource = undefined;
      patternCacheScale = 0;
      return;
    }

    const entries = [...patternCache.values()];
    patternCache.clear();
    patternCacheBytes = 0;
    patternCacheSource = undefined;
    patternCacheScale = 0;
    for (const { region } of entries) {
      retirePatternRegion(region, commands);
    }
  }

  /** Destroys a pattern region immediately or once pending readers in `commands` submit. */
  function retirePatternRegion(region: PatternRegion['region'], commands?: ReturnType<typeof commandBatch>) {
    if (!commands) {
      region.destroy();
      return;
    }

    commands.encoder();
    pendingPatternBytes += region.bytes;
    commands.afterSubmit(() => {
      region.destroy();
      pendingPatternBytes -= region.bytes;
    });
  }

  function pickupBinding(tile: AbrTile, pickup: AbrPickup | undefined, centerX = 0, centerY = 0) {
    const placement = pickupOffsets.placement, flags = pickupOffsets.flags;
    const clip = pickupOffsets.clip, sampleSize = pickupOffsets.sampleSize;
    pickupData[placement] = pickup?.x ?? 0;
    pickupData[placement + 1] = pickup?.y ?? 0;
    pickupData[placement + 2] = pickup?.width ?? 1;
    pickupData[placement + 3] = pickup?.height ?? 1;
    pickupData[flags + pickupFlagsLane.active] = Number(!!pickup);
    pickupData[flags + pickupFlagsLane.strength] = pickup?.strength ?? 0;
    pickupData[flags + pickupFlagsLane.fingerPainting] = Number(!!pickup?.fingerPainting);
    pickupData[flags + pickupFlagsLane.mode] =
      pickup?.history ? pickupMode.history : pickup?.mixer ? pickupMode.mixer : pickupMode.retouch;
    pickupData[clip] = pickup?.clip?.[0] ?? 0;
    pickupData[clip + 1] = pickup?.clip?.[1] ?? 0;
    pickupData[clip + 2] = pickup?.clip?.[2] ?? 1;
    pickupData[clip + 3] = pickup?.clip?.[3] ?? 1;
    pickupData[sampleSize] = pickup?.patch.width ?? 256;
    pickupData[sampleSize + 1] = pickup?.patch.height ?? 256;
    pickupData[pickupOffsets.center] = centerX;
    pickupData[pickupOffsets.center + 1] = centerY;
    tile.pickupParams.write(pickupData.buffer);
    const image = pickup?.patch.texture ?? tile.base;
    const binding = bindingsFor(tile);
    const cache = binding.composites;
    let group = cache.get(image);
    if (!group) {
      group = root.createBindGroup(compositeLayout, {
        base: tile.base,
        mask: tile.mask,
        paint: tile.paint,
        dual: tile.dualMask,
        pattern: binding.pattern,
        params: tile.params,
        pickup: image,
        pickupSampler: pipelines.sampler,
        pickupParams: tile.pickupParams
      });
      cache.set(image, group);
    }
    return group;
  }

  /** Bindings follow the scratch tile, not its world coordinate. Weak keys let
   * resized pickup textures and retired tiles be reclaimed; prepare resets preset resources.
   */
  /** The tile's bindings, with the groups that read its current pattern; switching patterns reuses their groups. */
  function bindingsFor(tile: AbrTile) {
    let value = bindings.get(tile);
    if (!value) {
      value = createBindings(tile);
      bindings.set(tile, value);
    }

    const pattern = tile.pattern?.region.texture ?? tip!;
    if (value.pattern !== pattern) {
      let groups = value.patternGroups.get(pattern);
      if (!groups) {
        groups = createPatternGroups(tile, pattern);
        value.patternGroups.set(pattern, groups);
      }

      Object.assign(value, groups, { pattern });
    }

    return value;
  }

  /** Bindings of one tile. The cached origin and color describe the tile's params buffer, whatever its pattern. */
  function createBindings(tile: AbrTile) {
    if (!tip || !dual) {
      throw new Error('Prepare an ABR preset before drawing.');
    }

    const pattern = tile.pattern?.region.texture ?? tip;
    const groups = createPatternGroups(tile, pattern);
    return {
      pattern,
      ...groups,
      stamps: root.createBindGroup(stampStorageLayout, { stamps: tile.stamps }),
      patternGroups: new WeakMap<CoverageTexture | PatternRegion['region']['texture'], ReturnType<typeof createPatternGroups>>([[pattern, groups]]),
      color: { x: 0, y: 0, z: 0 },
      originX: Number.NaN,
      originY: Number.NaN
    };
  }

  /** Bind groups that read `pattern`: stamp groups for both tips and the per-image composite groups. */
  function createPatternGroups(tile: AbrTile, pattern: CoverageTexture | PatternRegion['region']['texture']) {
    return {
      primary: root.createBindGroup(stampLayout, { params: tile.params, tip: tip!, pattern, sampler: pipelines.sampler }),
      secondary: root.createBindGroup(stampLayout, { params: tile.params, tip: dual!, pattern, sampler: pipelines.sampler }),
      composites: new WeakMap<TgpuTexture, ReturnType<typeof root.createBindGroup<typeof compositeLayout.entries>>>()
    };
  }
}

/** The prepared preset without document layers, history or resource pixels, so nothing
 * from an earlier document stays reachable after its stroke ends.
 */
type PreparedSettings = Pick<AbrRasterSettings, 'values' | 'tipLodBias' | 'blendMode'> & {
  pattern: boolean;
  dual: boolean;
  smudge: boolean;
  mixer: boolean;
  /** Pixel size of the primary tip, for mapping traced source coordinates to its texture. */
  tipSize: { width: number; height: number };
  tipLevels: number;
  dualLevels: number;
};

/** Tile-local mapping of a captured canvas patch; uniforms are consumed before the next write. */
type AbrPickup = {
  /** Valid carried image overlap in patch UV coordinates. Newly grown pickup pixels load before they paint. */
  clip?: readonly [number, number, number, number];
  patch:
    | Awaited<ReturnType<ReturnType<typeof createCanvasPickup>['capture']>>
    | ReturnType<ReturnType<typeof createMixerWells>['step']>;
  x: number;
  y: number;
  width: number;
  height: number;
  strength: number;
  fingerPainting: boolean;
  mixer?: boolean;
  history?: boolean;
};

/** A stamp can span submissions while its tiles load. Track its last draw's
 * batch version, rather than the version at upload, before recycling its bytes.
 */
function createDirectStamp(root: TgpuRoot) {
  return {
    buffer: root.createBuffer(d.arrayOf(Stamp, 1)).$usage('vertex'),
    batch: undefined as ReturnType<typeof commandBatch> | undefined,
    version: 0
  };
}

/** Extra ABR scratch survives eviction and disposable preview copies along with the ordinary mask. */
export type AbrTile = ReturnType<typeof createAbrTile>;

/** A texture pattern rasterized for one tile's world coordinates. */
type PatternRegion = {
  region: ReturnType<ReturnType<typeof createPatternRasterGpu>['rasterize']>;
  source: symbol;
  tx: number;
  ty: number;
  scale: number;
};

/** Maximum cached 256×256 pattern tiles shared across all scratch tiles (8 MiB). */
const maxPatternRegions = 32;

function createAbrTile(root: TgpuRoot, base: Texture, mask: Texture, capacity: number) {
  const paint = storageTexture(root),
    dualMask = storageTexture(root);
  const params = root.createBuffer(Params).$usage('uniform');
  const pickupParams = root.createBuffer(PickupParams).$usage('uniform');
  const stamps = root.createBuffer(d.arrayOf(Stamp, capacity)).$usage('vertex', 'storage');
  const planRows = root.createBuffer(d.arrayOf(PlanRow, capacity)).$usage('vertex');
  const quads = root.createBuffer(d.arrayOf(TracedQuad, capacity)).$usage('vertex');
  const coverage = createAbrCoverage(root.device, { mask: root.unwrap(mask), paint: root.unwrap(paint), dual: root.unwrap(dualMask) });
  const tile = {
    capacity,
    coverage,
    /** Additional ABR textures and instance data, excluding borrowed base/mask and small uniforms. */
    bytes: (): number => 256 * 256 * 4 * 2 + capacity * 144 + (tile.maskBatch?.bytes ?? 0),
    /** Borrowed shared pattern region for the tile currently being drawn. */
    pattern: undefined as PatternRegion | undefined,
    maskBatch: undefined as ReturnType<ReturnType<typeof createMaskRasterGpu>['createBatch']> | undefined,
    paint,
    dualMask,
    params,
    pickupParams,
    stamps,
    planRows,
    quads,
    paintView: coverage.views.paint,
    dualView: coverage.views.dual,
    maskView: coverage.views.mask,
    base,
    mask,
    destroy() {
      tile.maskBatch?.destroy();
      tile.pattern = undefined;
      paint.destroy();
      dualMask.destroy();
      params.destroy();
      pickupParams.destroy();
      stamps.destroy();
      planRows.destroy();
      quads.destroy();
    }
  };
  return tile;
}

function texture(root: TgpuRoot, side = 256) {
  return root.createTexture({ size: [side, side], format: 'rgba8unorm' }).$usage('sampled', 'render');
}

function storageTexture(root: TgpuRoot, side = 256) {
  return root.createTexture({ size: [side, side], format: 'rgba8unorm' }).$usage('sampled', 'render', 'storage');
}

type Texture = ReturnType<typeof texture>;

/** Tile plan for secondary slots in a mixed batch: 256 empty rows. Plans are immutable, so one is shared. */
const emptyTilePlan: Parameters<ReturnType<typeof createTipRasterGpu>['prepare']>[0][number] = {
  width: 256,
  height: 256,
  rows: Array.from({ length: 256 }, () => [])
};

/** Limits serial mask accumulation even when a pointer packet contains thousands of stamps. */
const sampledMaskBatchLimit = 512;

/** Covered pixels per progress batch of batched masks: amortizes mask scratch copies on large tips. */
const maskBatchCoverage = 2 * 1024 * 1024;

/** Floats of one TracedQuad instance. */
const tracedQuadFloats = d.sizeOf(TracedQuad) / 4;

/** A transformed sampled tip produced by the stroke sampler. */
type SampledTip = NonNullable<NonNullable<Dab['abr']>['sampledTip']>;

/** Sampled tips of the primary or secondary dabs in order, or undefined when one of them has none. */
function sampledTipsOf(dabs: readonly Dab[], secondary: boolean): SampledTip[] | undefined {
  const tips: SampledTip[] = [];
  for (const dab of dabs) {
    if (!!dab.abr?.secondary !== secondary) {
      continue;
    }

    if (!dab.abr?.sampledTip) {
      return undefined;
    }

    tips.push(dab.abr.sampledTip);
  }

  return tips;
}

/** Coverage bytes that one chunk of a batched mask draw may hold: four full tiles (1 MiB of u32 scratch). */
const maskCoverageEntries = 4 * 256 * 256;

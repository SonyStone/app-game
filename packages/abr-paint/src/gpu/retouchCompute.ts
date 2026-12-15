import {
  blendModeId,
  brushNoise,
  decodePremultiplied,
  encodePremultiplied,
  fingerPaintCompositeInSpace,
  grain,
  lockAlpha,
  mixerComposite,
  mixerPaint,
  mixerPickup,
  mixerReservoir,
  planCanvasPickup,
  retouchCompositeInSpace,
  sampleMixing,
  smudgeCarry,
  spacingCoverage,
  textureCoverage,
  textureTone
} from '@app-game/abr-brush/effects';
import { paintModes } from '@app-game/abr-brush/paintBlend';
import { pencilCoverage, usesPencilCoverage } from '@app-game/abr-brush/pencil';
import { d, std, tgpu, type SampledFlag, type TgpuRoot, type TgpuSampler, type TgpuTexture } from 'typegpu';
import { TILE_SIZE, type Dab } from '../input';
import type { AbrRasterSettings } from './abrStamps';
import type { PickupLayer } from './canvasPickup';
import { commandBatch } from './commandBatch';
import type { createMixerWells } from './mixerWells';
import { directStampBounds } from './stampBounds';

/** Host hooks allowing batched GPU compute retouch for MixB and SmTl directly on a tile atlas. */
export type AbrRetouchComputeHost<Layer extends PickupLayer> = {
  /** Active layer receiving deposited marks. */
  layer: () => Layer;
  /** Current ABR raster settings (tip, pattern, texture/noise/blend/alphaLock). */
  settings: () => AbrRasterSettings<Layer> | undefined;
  /** Prepared primary tip texture and sampler owned by AbrStamps. */
  primaryTip: () => { texture: TgpuTexture & SampledFlag; sampler: TgpuSampler } | undefined;
  /** Ensures the shared cached 256×256 pattern tile `(tx, ty)` is rasterized into `commands`. */
  ensurePattern: (commands: ReturnType<typeof commandBatch>, tx: number, ty: number) => { texture: TgpuTexture } | undefined;
  /** Whether a tile coordinate lies within the document bounds. */
  allowsTile: (key: string) => boolean;
  /** Maximum writable tiles that can stay resident together (0 when paintBounds/clip/non-shared-scratch prevent direct compute). */
  directComputeCapacity: () => number;
  /** Reads a committed or live-stroke source tile texture at mip 0 without allocating writable scratch. */
  readSourceTile: (
    layer: Layer,
    key: string,
    flush: (source?: TgpuTexture) => void
  ) => Promise<(TgpuTexture & SampledFlag) | undefined>;
  /** Acquires writable tiles for copy-back. Caller guarantees `tiles.length <= directComputeCapacity()`. */
  acquireTiles: (
    layer: Layer,
    tiles: readonly { key: string }[],
    commands: ReturnType<typeof commandBatch>,
    upcoming?: () => readonly string[]
  ) => Promise<
    readonly {
      key: string;
      texture: TgpuTexture;
      commit: (bounds: { x: number; y: number; width: number; height: number }) => void;
    }[]
  >;
  /** Whether direct/batched retouch optimizations are enabled (false in multipass reference checks). */
  directEnabled: () => boolean;
};

/** Whether the current stroke settings can execute on the batched GPU compute retouch path without allocating GPU state. */
export function canRunRetouchCompute<Layer extends PickupLayer>(
  host: AbrRetouchComputeHost<Layer>,
  toolKind: 'mixer' | 'smudge',
  toolLayers: readonly Layer[],
  allLayers: boolean,
  pickupScale: number | undefined
) {
  if (!host.directEnabled() || host.directComputeCapacity() <= 0) {
    return false;
  }

  const settings = host.settings();
  if (!settings || !host.primaryTip()) {
    return false;
  }

  if (settings.values.useWetEdges || (settings.values.useDualBrush && settings.dual) || settings.historySource) {
    return false;
  }

  if (allLayers) {
    const visible = toolLayers.filter((layer) => layer.visible && layer.opacity > 0);
    if (visible.length !== 1 || visible[0] !== host.layer() || visible[0]!.opacity !== 1) {
      return false;
    }
  }

  if (toolKind === 'smudge' && pickupScale === undefined && settings.size > 1024) {
    return false;
  }

  return true;
}

/**
 * Batched GPU compute retouch solver for Mixer Brush (dry & wet) and Smudge.
 * Copies touched tiles into a flat storage atlas, runs an entire chunk of dabs in ONE compute pass
 * (eliminating per-dab render passes, canvasPickup texture churn, and per-dab queue submissions),
 * and copies modified tiles back to document storage.
 */
export function createRetouchCompute<Layer extends PickupLayer>(root: TgpuRoot, host: AbrRetouchComputeHost<Layer>) {
  const device = root.device;
  const sampler = root.createSampler({ minFilter: 'linear', magFilter: 'linear' });
  const paramsBuffer = root.createBuffer(RetouchParams).$usage('uniform');
  const tileGridBuffer = root.createBuffer(d.arrayOf(d.vec2i, maxGridCells)).$usage('storage');
  const dabsBuffer = root.createBuffer(d.arrayOf(RetouchDab, maxDryChunkDabs)).$usage('storage');
  const dryDispatchesBuffer = root.createBuffer(d.arrayOf(DryTileDispatch, maxAtlasTiles)).$usage('storage');
  const tileDabsBuffer = root.createBuffer(d.arrayOf(d.u32, maxTileDabRefs)).$usage('storage');

  const indexBuffers = Array.from({ length: maxWetChunkDabs }, (_, i) => root.createBuffer(d.u32, i).$usage('uniform'));
  const indexGroups = indexBuffers.map((buffer) => root.createBindGroup(indexLayout, { index: buffer }));
  const rawIndexGroups = indexGroups.map((group) => root.unwrap(group));

  let tileAtlasCapacity = 0;
  let tileAtlasBuffer: ReturnType<typeof createAtlasBuffer> | undefined;
  let patternAtlasCapacity = 0;
  let patternAtlasBuffer = root.createBuffer(d.arrayOf(d.u32, 1)).$usage('storage');
  let atlasGroup: ReturnType<typeof root.createBindGroup<typeof atlasLayout.entries>> | undefined;

  let wellReservoirBuffer: ReturnType<typeof createWellBuffer> | undefined;
  let wellPickupBuffer: ReturnType<typeof createWellBuffer> | undefined;
  let wellFullReservoirBuffer: ReturnType<typeof createWellBuffer> | undefined;
  let wellFullPickupBuffer: ReturnType<typeof createWellBuffer> | undefined;
  let wellResampleParamsBuffer: ReturnType<typeof createResampleParamsBuffer> | undefined;
  let wellResamplePipeline: ReturnType<typeof root.createComputePipeline> | undefined;
  let mixerStepGroups = new WeakMap<TgpuTexture, ReturnType<typeof root.createBindGroup<typeof mixerStepLayout.entries>>>();
  let dryDepositGroups = new WeakMap<TgpuTexture, ReturnType<typeof root.createBindGroup<typeof dryLayout.entries>>>();

  type SmudgeWellGroup = ReturnType<typeof root.createBindGroup<typeof smudgeWellLayout.entries>>;
  type SmudgeDepositGroup = ReturnType<typeof root.createBindGroup<typeof smudgeDepositLayout.entries>>;

  let smudgeBanks: [SmudgeBank, SmudgeBank] | undefined;
  let smudgeWellGroups: [SmudgeWellGroup, SmudgeWellGroup] | undefined;
  let smudgeDepositGroups = new WeakMap<TgpuTexture, [SmudgeDepositGroup, SmudgeDepositGroup]>();
  let smudgeFront = 0;
  let smudgePrev: { width: number; height: number; pixelsWide: number; pixelsHigh: number } | undefined;

  let dryPipeline: ReturnType<typeof root.createComputePipeline> | undefined;
  let mixerWellPipeline: ReturnType<typeof root.createComputePipeline> | undefined;
  let mixerDepositPipeline: ReturnType<typeof root.createComputePipeline> | undefined;
  let smudgeWellPipeline: ReturnType<typeof root.createComputePipeline> | undefined;
  let smudgeDepositPipeline: ReturnType<typeof root.createComputePipeline> | undefined;

  let wellsLoaded = false;
  let activeWellSide = 256;

  // Persistent stroke-lifetime atlas residency: tiles stay in GPU storage across chunks and input packets
  // until flushed for presentation, fallback, eviction overflow, or stroke commit.
  const residentSlots = new Map<string, ResidentAtlasSlot>();
  let usedTileSlots = 0;
  let usedPatternSlots = 0;
  let lastPresentedAt = 0;
  let presentedAny = false;
  let pendingMixer:
    | {
        dabs: Dab[];
        mixer: NonNullable<AbrRasterSettings<Layer>['mixer']>;
        wells: ReturnType<typeof createMixerWells>;
        state: { previous?: { x: number; y: number; step?: number } };
      }
    | undefined;
  let pendingSmudge:
    | {
        dabs: Dab[];
        smudge: NonNullable<AbrRasterSettings<Layer>['smudge']>;
        foreground: string;
        state: { previous?: { x: number; y: number; step?: number } };
      }
    | undefined;

  const gridData = new Int32Array(maxGridCells * 2);
  const dabUpload = new ArrayBuffer(maxDryChunkDabs * dabByteSize);
  const dabFloats = new Float32Array(dabUpload);
  const dabInts = new Int32Array(dabUpload);
  const dryDispatchData = new Int32Array(maxAtlasTiles * 12);
  const tileDabRefs = new Uint32Array(maxTileDabRefs);

  return {
    /** Resets per-stroke carried smudge state, well residency, and persistent tile atlas slots. */
    resetStroke() {
      smudgePrev = undefined;
      smudgeFront = 0;
      wellsLoaded = false;
      activeWellSide = 256;
      residentSlots.clear();
      usedTileSlots = 0;
      usedPatternSlots = 0;
      lastPresentedAt = 0;
      presentedAny = false;
      pendingMixer = undefined;
      pendingSmudge = undefined;
    },
    /** Copies any dirty atlas tiles back to writable document textures. Set `evict` to drop residency afterwards. */
    flushDirtyTiles,
    /** Copies modified compute wells back into `mixerWells`'s persistent 256×256 rgba16float textures. */
    syncWellsToTextures,
    /** Runs a batch of primary Mixer dabs (using the dry solid fast path when eligible, else wet compute). */
    async paintMixer(
      dabs: readonly Dab[],
      mixer: NonNullable<AbrRasterSettings<Layer>['mixer']>,
      wells: ReturnType<typeof createMixerWells>,
      state: { previous?: { x: number; y: number; step?: number } },
      batchDabs: boolean,
      onPaintProgress?: () => Promise<void>
    ): Promise<number> {
      if (!dabs.length) {
        return 0;
      }

      if (!batchDabs || hasOversizedDab(dabs, mixer.pickupScale)) {
        await drainPendingDabs();
        return runMixerDabs(dabs, mixer, wells, state, batchDabs, onPaintProgress);
      }

      if (!pendingMixer) {
        pendingMixer = { dabs: [], mixer, wells, state };
      }

      pendingMixer.dabs.push(...dabs);
      const isDry = wells.uniformDryColor() !== undefined && pendingMixer.dabs.every((dab) => (dab.abr?.mixing?.wet ?? mixer.wet) <= 0);
      const chunkLimit = isDry ? maxDryChunkDabs : maxWetChunkDabs;

      while (pendingMixer && pendingMixer.dabs.length >= chunkLimit) {
        const slice = pendingMixer.dabs.splice(0, chunkLimit);
        if (!pendingMixer.dabs.length) {
          pendingMixer = undefined;
        }

        const consumed = await runMixerDabs(slice, mixer, wells, state, true, undefined);
        if (consumed < slice.length) {
          // Rare fallback inside a chunk: flush remaining buffered dabs is impossible, drop compute.
          pendingMixer = undefined;
          return dabs.length;
        }

        if (onPaintProgress && (!presentedAny || performance.now() - lastPresentedAt >= 8)) {
          await onPaintProgress();
          presentedAny = true;
          lastPresentedAt = performance.now();
        }
      }

      if (pendingMixer && pendingMixer.dabs.length > 0 && onPaintProgress && (!presentedAny || performance.now() - lastPresentedAt >= 8)) {
        await drainPendingDabs();
        await onPaintProgress();
        presentedAny = true;
        lastPresentedAt = performance.now();
      }

      return dabs.length;
    },
    /** Runs a batch of primary Smudge dabs in chunked compute passes. */
    async paintSmudge(
      dabs: readonly Dab[],
      smudge: NonNullable<AbrRasterSettings<Layer>['smudge']>,
      foreground: string,
      state: { previous?: { x: number; y: number; step?: number } },
      batchDabs: boolean,
      onPaintProgress?: () => Promise<void>
    ): Promise<number> {
      if (!dabs.length) {
        return 0;
      }

      if (!batchDabs || hasOversizedDab(dabs, smudge.pickupScale)) {
        await drainPendingDabs();
        return runSmudgeDabs(dabs, smudge, foreground, state, batchDabs, onPaintProgress);
      }

      if (!pendingSmudge) {
        pendingSmudge = { dabs: [], smudge, foreground, state };
      }

      pendingSmudge.dabs.push(...dabs);
      while (pendingSmudge && pendingSmudge.dabs.length >= maxWetChunkDabs) {
        const slice = pendingSmudge.dabs.splice(0, maxWetChunkDabs);
        if (!pendingSmudge.dabs.length) {
          pendingSmudge = undefined;
        }

        const consumed = await runSmudgeDabs(slice, smudge, foreground, state, true, undefined);
        if (consumed < slice.length) {
          pendingSmudge = undefined;
          return dabs.length;
        }

        if (onPaintProgress && (!presentedAny || performance.now() - lastPresentedAt >= 8)) {
          await onPaintProgress();
          presentedAny = true;
          lastPresentedAt = performance.now();
        }
      }

      if (pendingSmudge && pendingSmudge.dabs.length > 0 && onPaintProgress && (!presentedAny || performance.now() - lastPresentedAt >= 8)) {
        await drainPendingDabs();
        await onPaintProgress();
        presentedAny = true;
        lastPresentedAt = performance.now();
      }

      return dabs.length;
    },
    /** Resident GPU memory owned by the compute retouch solver. */
    bytes() {
      const bankBytes = smudgeBanks ? smudgeBanks.reduce((sum, b) => sum + b.width * b.height * 4, 0) : 0;
      const wellBytes = (wellReservoirBuffer ? 2 * 256 * 256 * 8 : 0) + (wellFullReservoirBuffer ? 2 * 256 * 256 * 8 : 0);
      return (
        tileAtlasCapacity * tileBytes +
        patternAtlasCapacity * tileBytes +
        wellBytes +
        bankBytes +
        maxDryChunkDabs * dabByteSize +
        maxAtlasTiles * 48 +
        maxTileDabRefs * 4 +
        maxGridCells * 8 +
        d.sizeOf(RetouchParams) +
        indexBuffers.length * 4
      );
    },
    destroy() {
      paramsBuffer.destroy();
      tileGridBuffer.destroy();
      dabsBuffer.destroy();
      dryDispatchesBuffer.destroy();
      tileDabsBuffer.destroy();
      for (const buf of indexBuffers) {
        buf.destroy();
      }

      tileAtlasBuffer?.destroy();
      tileAtlasBuffer = undefined;
      tileAtlasCapacity = 0;
      patternAtlasBuffer.destroy();
      patternAtlasCapacity = 0;
      wellReservoirBuffer?.destroy();
      wellPickupBuffer?.destroy();
      wellFullReservoirBuffer?.destroy();
      wellFullPickupBuffer?.destroy();
      wellResampleParamsBuffer?.destroy();
      wellReservoirBuffer = undefined;
      wellPickupBuffer = undefined;
      wellFullReservoirBuffer = undefined;
      wellFullPickupBuffer = undefined;
      wellResampleParamsBuffer = undefined;
      mixerStepGroups = new WeakMap();
      dryDepositGroups = new WeakMap();
      smudgeBanks?.forEach((b) => b.texture.destroy());
      smudgeBanks = undefined;
      smudgeWellGroups = undefined;
      smudgeDepositGroups = new WeakMap();
      atlasGroup = undefined;
      wellsLoaded = false;
      activeWellSide = 256;
      residentSlots.clear();
      usedTileSlots = 0;
      usedPatternSlots = 0;
      pendingMixer = undefined;
      pendingSmudge = undefined;
    }
  };

  function hasOversizedDab(dabs: readonly Dab[], pickupScale: number | undefined) {
    for (const dab of dabs) {
      const diameter = Math.max(1, dab.radius) * 2;
      if (pickupScale === undefined && diameter > 1024) {
        return true;
      }

      const spanTiles = Math.ceil(diameter / TILE_SIZE) + 2;
      if (spanTiles * spanTiles > maxAtlasTiles) {
        return true;
      }
    }

    return false;
  }

  /** Executes any buffered Mixer or Smudge dabs before atlas flush, fallback, or presentation. */
  async function drainPendingDabs() {
    if (pendingMixer) {
      const batch = pendingMixer;
      pendingMixer = undefined;
      if (batch.dabs.length) {
        await runMixerDabs(batch.dabs, batch.mixer, batch.wells, batch.state, true, undefined);
      }
    }

    if (pendingSmudge) {
      const batch = pendingSmudge;
      pendingSmudge = undefined;
      if (batch.dabs.length) {
        await runSmudgeDabs(batch.dabs, batch.smudge, batch.foreground, batch.state, true, undefined);
      }
    }
  }

  /** Executes a concrete slice of Mixer dabs across dry or wet compute chunks. */
  async function runMixerDabs(
    dabs: readonly Dab[],
    mixer: NonNullable<AbrRasterSettings<Layer>['mixer']>,
    wells: ReturnType<typeof createMixerWells>,
    state: { previous?: { x: number; y: number; step?: number } },
    batchDabs: boolean,
    onPaintProgress?: () => Promise<void>
  ): Promise<number> {
    const settings = host.settings()!;
    const tipInfo = host.primaryTip()!;
    let index = 0;

    while (index < dabs.length) {
      const uniform = wells.uniformDryColor();
      const firstWet = dabs[index]!.abr?.mixing?.wet ?? mixer.wet;
      if (uniform !== undefined && firstWet <= 0) {
        const start = index;
        const dryChunkLimit = batchDabs ? maxDryChunkDabs : 1;
        const planned: PreparedDab[] = [];
        const depositTileMap = new Map<string, TileEntry>();
        let totalTileDabs = 0;

        while (index < dabs.length && planned.length < dryChunkLimit) {
          const dab = dabs[index]!;
          const wet = dab.abr?.mixing?.wet ?? mixer.wet;
          if (wet > 0) {
            break;
          }

          const radius = Math.max(1, dab.radius);
          const first = !state.previous;
          const prev = state.previous ?? { x: dab.x, y: dab.y, step: undefined };
          const dist = first ? 0 : Math.hypot(dab.x - prev.x, dab.y - prev.y) / (radius * 2);
          const spacingArg =
            first || !dab.abr?.spacingRatio
              ? undefined
              : {
                  ratio: dab.abr.spacingRatio,
                  step: (dab.abr.spacingStep ?? 0) / (radius * 2),
                  travelled: (prev.step ?? 0) / (radius * 2)
                };

          const dabTilesList = collectDepositTiles(dab);
          let addedTiles = 0;
          for (const entry of dabTilesList) {
            if (!depositTileMap.has(entry.key)) {
              addedTiles++;
            }
          }

          if (planned.length > 0 && (depositTileMap.size + addedTiles > maxAtlasTiles || totalTileDabs + dabTilesList.length > maxTileDabRefs)) {
            break;
          }

          const dose = wells.advanceDose(dab.flow, dist, spacingArg, 0);
          state.previous = { x: dab.x, y: dab.y, step: dab.abr?.spacingStep };
          index++;

          if (dose.available <= 0 || uniform[3] <= 0 || dabTilesList.length === 0) {
            continue;
          }

          const dabIndex = planned.length;
          const box = unionDabBox(dabTilesList);
          planned.push({
            dab,
            radius,
            region: { x: dab.x - radius, y: dab.y - radius, width: radius * 2, height: radius * 2 },
            box,
            clip: [0, 0, 1, 1],
            wet: 0,
            mix: 0,
            exchange: dose.exchange,
            available: dose.available,
            solid: [uniform[0] * dose.available, uniform[1] * dose.available, uniform[2] * dose.available, uniform[3] * dose.available],
            wellW: 256,
            wellH: 256,
            prevWellW: 256,
            prevWellH: 256,
            prevRegionW: radius * 2,
            prevRegionH: radius * 2,
            carryStrength: 0,
            depositStrength: 1,
            seed: [0, 0, 0, 0],
            deposit: true
          });

          for (const t of dabTilesList) {
            let existing = depositTileMap.get(t.key);
            if (!existing) {
              existing = {
                key: t.key,
                tx: t.tx,
                ty: t.ty,
                slot: depositTileMap.size,
                patternSlot: -1,
                writable: true,
                minX: t.bounds.x,
                minY: t.bounds.y,
                maxX: t.bounds.x + t.bounds.width,
                maxY: t.bounds.y + t.bounds.height,
                dabIndices: []
              };
              depositTileMap.set(t.key, existing);
            } else {
              existing.minX = Math.min(existing.minX, t.bounds.x);
              existing.minY = Math.min(existing.minY, t.bounds.y);
              existing.maxX = Math.max(existing.maxX, t.bounds.x + t.bounds.width);
              existing.maxY = Math.max(existing.maxY, t.bounds.y + t.bounds.height);
            }

            existing.dabIndices.push(dabIndex);
            totalTileDabs++;
          }
        }

        if (planned.length > 0) {
          await executeDryChunk(planned, [...depositTileMap.values()], settings, tipInfo);
          if (onPaintProgress && (!batchDabs || !presentedAny || performance.now() - lastPresentedAt >= 8)) {
            await onPaintProgress();
            presentedAny = true;
            lastPresentedAt = performance.now();
          }
        } else if (index === start) {
          break;
        }

        continue;
      }

      const wetChunkLimit = batchDabs ? maxWetChunkDabs : 1;
      const planned: PreparedDab[] = [];
      const allTiles = new Map<string, TileEntry>();
      let minTx = Infinity;
      let minTy = Infinity;
      let maxTx = -Infinity;
      let maxTy = -Infinity;

      while (index < dabs.length && planned.length < wetChunkLimit) {
        const dab = dabs[index]!;
        const radius = Math.max(1, dab.radius);
        const region = { x: dab.x - radius, y: dab.y - radius, width: radius * 2, height: radius * 2 };
        if (mixer.pickupScale === undefined && (region.width > 1024 || region.height > 1024)) {
          break;
        }

        const maxDim =
          mixer.pickupScale !== undefined
            ? Math.min(1024, Math.max(64, Math.ceil((Math.max(region.width, region.height) * mixer.pickupScale) / 64) * 64))
            : 1024;
        const plan = planCanvasPickup(region, maxDim);
        const depTiles = collectDepositTiles(dab);

        let nextMinTx = Math.min(minTx, plan.minX);
        let nextMaxTx = Math.max(maxTx, plan.maxX);
        let nextMinTy = Math.min(minTy, plan.minY);
        let nextMaxTy = Math.max(maxTy, plan.maxY);
        let added = 0;
        const seen = new Set<string>();
        for (let ty = plan.minY; ty <= plan.maxY; ty++) {
          for (let tx = plan.minX; tx <= plan.maxX; tx++) {
            const k = `${tx},${ty}`;
            if (!allTiles.has(k) && !seen.has(k)) {
              seen.add(k);
              added++;
            }
          }
        }

        for (const t of depTiles) {
          nextMinTx = Math.min(nextMinTx, t.tx);
          nextMaxTx = Math.max(nextMaxTx, t.tx);
          nextMinTy = Math.min(nextMinTy, t.ty);
          nextMaxTy = Math.max(nextMaxTy, t.ty);
          if (!allTiles.has(t.key) && !seen.has(t.key)) {
            seen.add(t.key);
            added++;
          }
        }

        const gridCells = (nextMaxTx - nextMinTx + 1) * (nextMaxTy - nextMinTy + 1);
        if (planned.length > 0 && (allTiles.size + added > maxAtlasTiles || gridCells > maxGridCells)) {
          break;
        }

        if (allTiles.size + added > maxAtlasTiles || gridCells > maxGridCells) {
          break;
        }

        minTx = nextMinTx;
        maxTx = nextMaxTx;
        minTy = nextMinTy;
        maxTy = nextMaxTy;

        const first = !state.previous;
        const prev = state.previous ?? { x: dab.x, y: dab.y, step: undefined };
        const dist = first ? 0 : Math.hypot(dab.x - prev.x, dab.y - prev.y) / (radius * 2);
        const spacingArg =
          first || !dab.abr?.spacingRatio
            ? undefined
            : {
                ratio: dab.abr.spacingRatio,
                step: (dab.abr.spacingStep ?? 0) / (radius * 2),
                travelled: (prev.step ?? 0) / (radius * 2)
              };
        const wet = dab.abr?.mixing?.wet ?? mixer.wet;
        const mix = dab.abr?.mixing?.mix ?? mixer.mix;
        const dose = wells.advanceDose(dab.flow, dist, spacingArg, wet);
        state.previous = { x: dab.x, y: dab.y, step: dab.abr?.spacingStep };
        index++;

        for (let ty = plan.minY; ty <= plan.maxY; ty++) {
          for (let tx = plan.minX; tx <= plan.maxX; tx++) {
            const key = `${tx},${ty}`;
            if (!allTiles.has(key)) {
              allTiles.set(key, {
                key,
                tx,
                ty,
                slot: -1,
                patternSlot: -1,
                writable: false,
                minX: TILE_SIZE,
                minY: TILE_SIZE,
                maxX: 0,
                maxY: 0,
                dabIndices: []
              });
            }
          }
        }

        for (const t of depTiles) {
          let entry = allTiles.get(t.key);
          if (!entry) {
            entry = {
              key: t.key,
              tx: t.tx,
              ty: t.ty,
              slot: -1,
              patternSlot: -1,
              writable: true,
              minX: t.bounds.x,
              minY: t.bounds.y,
              maxX: t.bounds.x + t.bounds.width,
              maxY: t.bounds.y + t.bounds.height,
              dabIndices: []
            };
            allTiles.set(t.key, entry);
          } else {
            entry.writable = true;
            entry.minX = Math.min(entry.minX, t.bounds.x);
            entry.minY = Math.min(entry.minY, t.bounds.y);
            entry.maxX = Math.max(entry.maxX, t.bounds.x + t.bounds.width);
            entry.maxY = Math.max(entry.maxY, t.bounds.y + t.bounds.height);
          }
        }

        planned.push({
          dab,
          radius,
          region,
          box: unionDabBox(depTiles),
          clip: [0, 0, 1, 1],
          wet,
          mix: wet > 0 ? mix : 0,
          exchange: dose.exchange,
          available: dose.available,
          solid: [0, 0, 0, 0],
          wellW: 256,
          wellH: 256,
          prevWellW: 256,
          prevWellH: 256,
          prevRegionW: region.width,
          prevRegionH: region.height,
          carryStrength: 0,
          depositStrength: 1,
          seed: [0, 0, 0, 0],
          deposit: depTiles.length > 0
        });
      }

      if (planned.length === 0) {
        await flushResidentDirtyTiles(true);
        syncWellsToTextures(wells);
        return index;
      }

      await executeWetMixerChunk(
        planned,
        [...allTiles.values()],
        { minTx, minTy, width: maxTx - minTx + 1, height: maxTy - minTy + 1 },
        settings,
        tipInfo,
        wells
      );
      if (onPaintProgress && (!batchDabs || !presentedAny || performance.now() - lastPresentedAt >= 8)) {
        await onPaintProgress();
        presentedAny = true;
        lastPresentedAt = performance.now();
      }
    }

    return index;
  }

  /** Executes a concrete slice of Smudge dabs across compute chunks. */
  async function runSmudgeDabs(
    dabs: readonly Dab[],
    smudge: NonNullable<AbrRasterSettings<Layer>['smudge']>,
    foreground: string,
    state: { previous?: { x: number; y: number; step?: number } },
    batchDabs: boolean,
    onPaintProgress?: () => Promise<void>
  ): Promise<number> {
    const settings = host.settings()!;
    const tipInfo = host.primaryTip()!;
    let index = 0;

    while (index < dabs.length) {
      const hadPrevious = smudgePrev !== undefined;
      const chunkLimit = batchDabs ? maxWetChunkDabs : 1;
      const planned: PreparedDab[] = [];
      const allTiles = new Map<string, TileEntry>();
      let minTx = Infinity;
      let minTy = Infinity;
      let maxTx = -Infinity;
      let maxTy = -Infinity;
      let maxChunkWellW = 0;
      let maxChunkWellH = 0;

      while (index < dabs.length && planned.length < chunkLimit) {
        const dab = dabs[index]!;
        const radius = Math.max(1, dab.radius);
        const region = { x: dab.x - radius, y: dab.y - radius, width: radius * 2, height: radius * 2 };
        if (smudge.pickupScale === undefined && (region.width > 1024 || region.height > 1024)) {
          break;
        }

        const maxDim =
          smudge.pickupScale !== undefined
            ? Math.min(1024, Math.max(64, Math.ceil((Math.max(region.width, region.height) * smudge.pickupScale) / 64) * 64))
            : 1024;
        const plan = planCanvasPickup(region, maxDim);
        const first = !state.previous;
        const shouldDeposit = !(first && !smudge.fingerPainting);
        const depTiles = shouldDeposit ? collectDepositTiles(dab) : [];

        let nextMinTx = Math.min(minTx, plan.minX);
        let nextMaxTx = Math.max(maxTx, plan.maxX);
        let nextMinTy = Math.min(minTy, plan.minY);
        let nextMaxTy = Math.max(maxTy, plan.maxY);
        let added = 0;
        const seen = new Set<string>();
        for (let ty = plan.minY; ty <= plan.maxY; ty++) {
          for (let tx = plan.minX; tx <= plan.maxX; tx++) {
            const k = `${tx},${ty}`;
            if (!allTiles.has(k) && !seen.has(k)) {
              seen.add(k);
              added++;
            }
          }
        }

        for (const t of depTiles) {
          nextMinTx = Math.min(nextMinTx, t.tx);
          nextMaxTx = Math.max(nextMaxTx, t.tx);
          nextMinTy = Math.min(nextMinTy, t.ty);
          nextMaxTy = Math.max(nextMaxTy, t.ty);
          if (!allTiles.has(t.key) && !seen.has(t.key)) {
            seen.add(t.key);
            added++;
          }
        }

        const gridCells = (nextMaxTx - nextMinTx + 1) * (nextMaxTy - nextMinTy + 1);
        if (planned.length > 0 && (allTiles.size + added > maxAtlasTiles || gridCells > maxGridCells)) {
          break;
        }

        if (allTiles.size + added > maxAtlasTiles || gridCells > maxGridCells) {
          break;
        }

        minTx = nextMinTx;
        maxTx = nextMaxTx;
        minTy = nextMinTy;
        maxTy = nextMaxTy;
        maxChunkWellW = Math.max(maxChunkWellW, plan.width);
        maxChunkWellH = Math.max(maxChunkWellH, plan.height);

        const fingerSeed: readonly [number, number, number] | undefined =
          first && smudge.fingerPainting
            ? dab.abr
              ? [dab.abr.data[12]!, dab.abr.data[13]!, dab.abr.data[14]!]
              : hexColor(foreground)
            : undefined;

        const validWidth = smudgePrev ? Math.min(1, smudgePrev.width / region.width) : 1;
        const validHeight = smudgePrev ? Math.min(1, smudgePrev.height / region.height) : 1;
        const clip: [number, number, number, number] = [
          (1 - validWidth) / 2,
          (1 - validHeight) / 2,
          (1 + validWidth) / 2,
          (1 + validHeight) / 2
        ];
        const carryStrength = smudgePrev || fingerSeed ? smudge.strength : 0;
        const prevRegionW = smudgePrev?.width ?? region.width;
        const prevRegionH = smudgePrev?.height ?? region.height;
        const prevWellW = smudgePrev?.pixelsWide ?? plan.width;
        const prevWellH = smudgePrev?.pixelsHigh ?? plan.height;

        smudgePrev = { width: region.width, height: region.height, pixelsWide: plan.width, pixelsHigh: plan.height };
        state.previous = { x: dab.x, y: dab.y, step: dab.abr?.spacingStep };
        index++;

        for (let ty = plan.minY; ty <= plan.maxY; ty++) {
          for (let tx = plan.minX; tx <= plan.maxX; tx++) {
            const key = `${tx},${ty}`;
            if (!allTiles.has(key)) {
              allTiles.set(key, {
                key,
                tx,
                ty,
                slot: -1,
                patternSlot: -1,
                writable: false,
                minX: TILE_SIZE,
                minY: TILE_SIZE,
                maxX: 0,
                maxY: 0,
                dabIndices: []
              });
            }
          }
        }

        for (const t of depTiles) {
          let entry = allTiles.get(t.key);
          if (!entry) {
            entry = {
              key: t.key,
              tx: t.tx,
              ty: t.ty,
              slot: -1,
              patternSlot: -1,
              writable: true,
              minX: t.bounds.x,
              minY: t.bounds.y,
              maxX: t.bounds.x + t.bounds.width,
              maxY: t.bounds.y + t.bounds.height,
              dabIndices: []
            };
            allTiles.set(t.key, entry);
          } else {
            entry.writable = true;
            entry.minX = Math.min(entry.minX, t.bounds.x);
            entry.minY = Math.min(entry.minY, t.bounds.y);
            entry.maxX = Math.max(entry.maxX, t.bounds.x + t.bounds.width);
            entry.maxY = Math.max(entry.maxY, t.bounds.y + t.bounds.height);
          }
        }

        planned.push({
          dab,
          radius,
          region,
          box: unionDabBox(depTiles),
          clip,
          wet: 0,
          mix: 0,
          exchange: 0,
          available: 0,
          solid: [0, 0, 0, 0],
          wellW: plan.width,
          wellH: plan.height,
          prevWellW,
          prevWellH,
          prevRegionW,
          prevRegionH,
          carryStrength,
          depositStrength: first && smudge.fingerPainting ? smudge.strength : 1,
          seed: fingerSeed ? [fingerSeed[0], fingerSeed[1], fingerSeed[2], 1] : [0, 0, 0, 0],
          deposit: shouldDeposit && depTiles.length > 0
        });
      }

      if (planned.length === 0) {
        await flushResidentDirtyTiles(true);
        return index;
      }

      await executeSmudgeChunk(
        planned,
        [...allTiles.values()],
        { minTx, minTy, width: maxTx - minTx + 1, height: maxTy - minTy + 1 },
        maxChunkWellW,
        maxChunkWellH,
        hadPrevious,
        settings,
        tipInfo
      );
      if (onPaintProgress && (!batchDabs || !presentedAny || performance.now() - lastPresentedAt >= 8)) {
        await onPaintProgress();
        presentedAny = true;
        lastPresentedAt = performance.now();
      }
    }

    return index;
  }

  /** Executes one tile-batched dry Mixer chunk (zero well updates, one dispatch per touched tile). */
  async function executeDryChunk(
    planned: readonly PreparedDab[],
    tiles: readonly TileEntry[],
    settings: AbrRasterSettings<Layer>,
    tipInfo: { texture: TgpuTexture & SampledFlag; sampler: TgpuSampler }
  ) {
    const usePattern = !!(settings.values.useTexture && settings.pattern);
    await prepareAtlasForChunk(tiles, usePattern);
    const commands = commandBatch(device);
    try {
      await loadTilesIntoAtlas(tiles, usePattern, commands);

      writeParams(settings, { minTx: 0, minTy: 0, width: 0, height: 0 }, true);
      uploadDabs(planned, true);

      let dabRefOffset = 0;
      for (let t = 0; t < tiles.length; t++) {
        const entry = tiles[t]!;
        const at = t * 12;
        dryDispatchData[at] = entry.slot;
        dryDispatchData[at + 1] = entry.patternSlot;
        dryDispatchData[at + 2] = entry.tx;
        dryDispatchData[at + 3] = entry.ty;
        dryDispatchData[at + 4] = dabRefOffset;
        dryDispatchData[at + 5] = entry.dabIndices.length;
        dryDispatchData[at + 6] = entry.minX;
        dryDispatchData[at + 7] = entry.minY;
        dryDispatchData[at + 8] = entry.maxX;
        dryDispatchData[at + 9] = entry.maxY;
        dryDispatchData[at + 10] = 0;
        dryDispatchData[at + 11] = 0;
        for (const dabIdx of entry.dabIndices) {
          tileDabRefs[dabRefOffset++] = dabIdx;
        }
      }

      device.queue.writeBuffer(root.unwrap(dryDispatchesBuffer), 0, dryDispatchData, 0, tiles.length * 12);
      device.queue.writeBuffer(root.unwrap(tileDabsBuffer), 0, tileDabRefs, 0, dabRefOffset);

      dryPipeline ??= root.createComputePipeline({ compute: dryMixerDepositKernel });
      let dryGroup = dryDepositGroups.get(tipInfo.texture);
      if (!dryGroup) {
        dryGroup = root.createBindGroup(dryLayout, {
          dispatches: dryDispatchesBuffer,
          tileDabs: tileDabsBuffer,
          tip: tipInfo.texture,
          sampler: tipInfo.sampler
        });
        dryDepositGroups.set(tipInfo.texture, dryGroup);
      }

      const pass = commands.encoder().beginComputePass();
      pass.setPipeline(root.unwrap(dryPipeline));
      pass.setBindGroup(0, root.unwrap(atlasGroup!));
      pass.setBindGroup(1, root.unwrap(dryGroup));
      for (let t = 0; t < tiles.length; t++) {
        const entry = tiles[t]!;
        const w = entry.maxX - entry.minX;
        const h = entry.maxY - entry.minY;
        if (w <= 0 || h <= 0) {
          continue;
        }

        pass.setBindGroup(2, rawIndexGroups[t]!);
        pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
      }

      pass.end();
    } finally {
      commands.flush();
    }
  }

  /** Executes one wet Mixer chunk in a single compute pass (well update + deposit per dab). */
  async function executeWetMixerChunk(
    planned: readonly PreparedDab[],
    tiles: readonly TileEntry[],
    grid: GridExtent,
    settings: AbrRasterSettings<Layer>,
    tipInfo: { texture: TgpuTexture & SampledFlag; sampler: TgpuSampler },
    wells: ReturnType<typeof createMixerWells>
  ) {
    ensureWellBuffers();
    const usePattern = !!(settings.values.useTexture && settings.pattern);
    await prepareAtlasForChunk(tiles, usePattern);

    const commands = commandBatch(device);
    try {
      if (!wellsLoaded) {
        const desiredSide = mixerWellSideFor(settings);
        activeWellSide = desiredSide;
        const textures = wells.wellTextures();
        const encoder = commands.encoder();
        if (desiredSide < 256) {
          ensureFullWellBuffers();
          encoder.copyTextureToBuffer(
            { texture: root.unwrap(textures.reservoir) },
            { buffer: root.unwrap(wellFullReservoirBuffer!), bytesPerRow: 256 * 8 },
            [256, 256]
          );
          encoder.copyTextureToBuffer(
            { texture: root.unwrap(textures.pickup) },
            { buffer: root.unwrap(wellFullPickupBuffer!), bytesPerRow: 256 * 8 },
            [256, 256]
          );
          encodeResampleWell(encoder, wellFullReservoirBuffer!, wellReservoirBuffer!, 256, desiredSide);
          encodeResampleWell(encoder, wellFullPickupBuffer!, wellPickupBuffer!, 256, desiredSide);
        } else {
          encoder.copyTextureToBuffer(
            { texture: root.unwrap(textures.reservoir) },
            { buffer: root.unwrap(wellReservoirBuffer!), bytesPerRow: 256 * 8 },
            [256, 256]
          );
          encoder.copyTextureToBuffer(
            { texture: root.unwrap(textures.pickup) },
            { buffer: root.unwrap(wellPickupBuffer!), bytesPerRow: 256 * 8 },
            [256, 256]
          );
        }

        wellsLoaded = true;
      }

      await loadTilesIntoAtlas(tiles, usePattern, commands);
      uploadGrid(tiles, grid);
      writeParams(settings, grid, true, activeWellSide);
      uploadDabs(planned, true);

      mixerWellPipeline ??= root.createComputePipeline({ compute: mixerWellKernel });
      mixerDepositPipeline ??= root.createComputePipeline({ compute: mixerDepositKernel });
      let stepGroup = mixerStepGroups.get(tipInfo.texture);
      if (!stepGroup) {
        stepGroup = root.createBindGroup(mixerStepLayout, {
          reservoir: wellReservoirBuffer!,
          pickup: wellPickupBuffer!,
          tip: tipInfo.texture,
          sampler: tipInfo.sampler
        });
        mixerStepGroups.set(tipInfo.texture, stepGroup);
      }

      const rawWell = root.unwrap(mixerWellPipeline);
      const rawDeposit = root.unwrap(mixerDepositPipeline);
      const wellWgs = Math.ceil(activeWellSide / 16);
      const pass = commands.encoder().beginComputePass();
      // Group 0 (atlas) and Group 1 (mixerStep) are shared identically across both pipelines, so bind once per pass.
      pass.setBindGroup(0, root.unwrap(atlasGroup!));
      pass.setBindGroup(1, root.unwrap(stepGroup));
      for (let i = 0; i < planned.length; i++) {
        const item = planned[i]!;
        pass.setBindGroup(2, rawIndexGroups[i]!);
        pass.setPipeline(rawWell);
        pass.dispatchWorkgroups(wellWgs, wellWgs);
        if (item.deposit) {
          const w = item.box.maxX - item.box.minX;
          const h = item.box.maxY - item.box.minY;
          if (w > 0 && h > 0) {
            pass.setPipeline(rawDeposit);
            pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
          }
        }
      }

      pass.end();
    } finally {
      commands.flush();
    }
  }

  /** Executes one Smudge chunk in a single compute pass (ping-pong carry bank + deposit per dab). */
  async function executeSmudgeChunk(
    planned: readonly PreparedDab[],
    tiles: readonly TileEntry[],
    grid: GridExtent,
    maxWellW: number,
    maxWellH: number,
    hadPrevious: boolean,
    settings: AbrRasterSettings<Layer>,
    tipInfo: { texture: TgpuTexture & SampledFlag; sampler: TgpuSampler }
  ) {
    const usePattern = !!(settings.values.useTexture && settings.pattern);
    await prepareAtlasForChunk(tiles, usePattern);

    const commands = commandBatch(device);
    try {
      ensureSmudgeBanks(maxWellW, maxWellH, planned[0]!.prevWellW, planned[0]!.prevWellH, hadPrevious, commands);
      await loadTilesIntoAtlas(tiles, usePattern, commands);
      uploadGrid(tiles, grid);
      writeParams(settings, grid, false);
      uploadDabs(planned, false);

      smudgeWellPipeline ??= root.createComputePipeline({ compute: smudgeWellKernel });
      smudgeDepositPipeline ??= root.createComputePipeline({ compute: smudgeDepositKernel });
      let depositGroups = smudgeDepositGroups.get(tipInfo.texture);
      if (!depositGroups) {
        depositGroups = [
          root.createBindGroup(smudgeDepositLayout, {
            bank: smudgeBanks![0].texture,
            tip: tipInfo.texture,
            sampler: tipInfo.sampler
          }),
          root.createBindGroup(smudgeDepositLayout, {
            bank: smudgeBanks![1].texture,
            tip: tipInfo.texture,
            sampler: tipInfo.sampler
          })
        ];
        smudgeDepositGroups.set(tipInfo.texture, depositGroups);
      }

      const rawWell = root.unwrap(smudgeWellPipeline);
      const rawDeposit = root.unwrap(smudgeDepositPipeline);
      const rawWellGroups = [root.unwrap(smudgeWellGroups![0]), root.unwrap(smudgeWellGroups![1])] as const;
      const rawDepGroups = [root.unwrap(depositGroups[0]), root.unwrap(depositGroups[1])] as const;
      const pass = commands.encoder().beginComputePass();
      // Group 0 (atlas) and Group 1 (index) are shared identically across both pipelines.
      pass.setBindGroup(0, root.unwrap(atlasGroup!));
      for (let i = 0; i < planned.length; i++) {
        const item = planned[i]!;
        const back = 1 - smudgeFront;
        pass.setBindGroup(1, rawIndexGroups[i]!);
        pass.setPipeline(rawWell);
        pass.setBindGroup(2, rawWellGroups[smudgeFront]!);
        pass.dispatchWorkgroups(Math.ceil(item.wellW / 16), Math.ceil(item.wellH / 16));
        if (item.deposit) {
          const w = item.box.maxX - item.box.minX;
          const h = item.box.maxY - item.box.minY;
          if (w > 0 && h > 0) {
            pass.setPipeline(rawDeposit);
            pass.setBindGroup(2, rawDepGroups[back]!);
            pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
          }
        }

        smudgeFront = back;
      }

      pass.end();
    } finally {
      commands.flush();
    }
  }

  /** Ensures persistent atlas buffers can fit `tiles` without overwriting live dirty slots. */
  async function prepareAtlasForChunk(tiles: readonly TileEntry[], usePattern: boolean) {
    let addedTiles = 0;
    let addedPatterns = 0;
    for (const entry of tiles) {
      const existing = residentSlots.get(entry.key);
      if (!existing || (existing.slot < 0 && entry.writable)) {
        addedTiles++;
      }

      if (usePattern && entry.writable && (!existing || existing.patternSlot < 0)) {
        addedPatterns++;
      }
    }

    const neededTiles = usedTileSlots + addedTiles;
    const neededPatterns = usedPatternSlots + addedPatterns;
    if (
      residentSlots.size > 0 &&
      (neededTiles > maxAtlasTiles ||
        neededPatterns > maxAtlasTiles ||
        neededTiles > tileAtlasCapacity ||
        neededPatterns > patternAtlasCapacity)
    ) {
      await flushResidentDirtyTiles(true);
      let freshPatterns = 0;
      if (usePattern) {
        for (const entry of tiles) {
          if (entry.writable) {
            freshPatterns++;
          }
        }
      }

      ensureAtlasCapacity(tiles.length, freshPatterns);
      return;
    }

    ensureAtlasCapacity(neededTiles, neededPatterns);
  }

  /** Copies modified compute wells back into `mixerWells`'s persistent 256×256 rgba16float textures. */
  function syncWellsToTextures(wells: ReturnType<typeof createMixerWells>, commands?: ReturnType<typeof commandBatch>) {
    if (!wellsLoaded || !wellReservoirBuffer || !wellPickupBuffer) {
      wellsLoaded = false;
      return;
    }

    const own = !commands;
    const batch = commands ?? commandBatch(device);
    const encoder = batch.encoder();
    const textures = wells.wellTextures();
    let srcReservoir = wellReservoirBuffer;
    let srcPickup = wellPickupBuffer;
    if (activeWellSide < 256) {
      ensureFullWellBuffers();
      encodeResampleWell(encoder, wellReservoirBuffer, wellFullReservoirBuffer!, activeWellSide, 256);
      encodeResampleWell(encoder, wellPickupBuffer, wellFullPickupBuffer!, activeWellSide, 256);
      srcReservoir = wellFullReservoirBuffer!;
      srcPickup = wellFullPickupBuffer!;
    }

    encoder.copyBufferToTexture(
      { buffer: root.unwrap(srcReservoir), bytesPerRow: 256 * 8 },
      { texture: root.unwrap(textures.reservoir) },
      [256, 256]
    );
    encoder.copyBufferToTexture(
      { buffer: root.unwrap(srcPickup), bytesPerRow: 256 * 8 },
      { texture: root.unwrap(textures.pickup) },
      [256, 256]
    );
    if (own) {
      batch.flush();
    }

    wellsLoaded = false;
    activeWellSide = 256;
  }

  /** Copies any modified resident atlas tiles back to writable document tiles after draining buffered dabs. */
  async function flushDirtyTiles(evict = false) {
    await drainPendingDabs();
    await flushResidentDirtyTiles(evict);
  }

  /** Copies currently resident dirty atlas slots back to writable document tiles without draining pending dabs. */
  async function flushResidentDirtyTiles(evict = false) {
    const dirty: ResidentAtlasSlot[] = [];
    for (const slot of residentSlots.values()) {
      if (slot.dirty && slot.slot >= 0 && slot.maxX > slot.minX && slot.maxY > slot.minY) {
        dirty.push(slot);
      }
    }

    if (dirty.length) {
      const commands = commandBatch(device);
      try {
        await storeTilesFromAtlas(dirty, commands);
      } finally {
        commands.flush();
      }

      for (const slot of dirty) {
        slot.dirty = false;
        slot.minX = TILE_SIZE;
        slot.minY = TILE_SIZE;
        slot.maxX = 0;
        slot.maxY = 0;
      }
    }

    if (evict) {
      residentSlots.clear();
      usedTileSlots = 0;
      usedPatternSlots = 0;
    }
  }

  /** Loads only newly touched source tiles and pattern tiles into the persistent compute atlases. */
  async function loadTilesIntoAtlas(
    tiles: readonly TileEntry[],
    usePattern: boolean,
    commands: ReturnType<typeof commandBatch>
  ) {
    const layer = host.layer();
    const pendingSources = new Set<TgpuTexture>();
    const flush = (source?: TgpuTexture) => {
      if (source && !pendingSources.has(source)) {
        return;
      }

      pendingSources.clear();
      commands.flush();
    };

    for (const entry of tiles) {
      let resident = residentSlots.get(entry.key);
      if (!resident) {
        const source = await host.readSourceTile(layer, entry.key, flush);
        let slot = -1;
        if (source) {
          slot = usedTileSlots++;
          commands.encoder().copyTextureToBuffer(
            { texture: root.unwrap(source) },
            { buffer: root.unwrap(tileAtlasBuffer!), offset: slot * tileBytes, bytesPerRow: TILE_SIZE * 4 },
            [TILE_SIZE, TILE_SIZE]
          );
          pendingSources.add(source);
        } else if (entry.writable) {
          slot = usedTileSlots++;
          commands.encoder().clearBuffer(root.unwrap(tileAtlasBuffer!), slot * tileBytes, tileBytes);
        }

        resident = {
          key: entry.key,
          tx: entry.tx,
          ty: entry.ty,
          slot,
          patternSlot: -1,
          dirty: false,
          minX: TILE_SIZE,
          minY: TILE_SIZE,
          maxX: 0,
          maxY: 0
        };
        residentSlots.set(entry.key, resident);
      } else if (resident.slot < 0 && entry.writable) {
        resident.slot = usedTileSlots++;
        commands.encoder().clearBuffer(root.unwrap(tileAtlasBuffer!), resident.slot * tileBytes, tileBytes);
      }

      if (usePattern && entry.writable && resident.patternSlot < 0) {
        const patternRegion = host.ensurePattern(commands, entry.tx, entry.ty);
        if (patternRegion) {
          resident.patternSlot = usedPatternSlots++;
          commands.encoder().copyTextureToBuffer(
            { texture: root.unwrap(patternRegion.texture) },
            { buffer: root.unwrap(patternAtlasBuffer), offset: resident.patternSlot * tileBytes, bytesPerRow: TILE_SIZE * 4 },
            [TILE_SIZE, TILE_SIZE]
          );
        }
      }

      entry.slot = resident.slot;
      entry.patternSlot = resident.patternSlot;
      if (entry.writable) {
        resident.dirty = true;
        resident.minX = Math.min(resident.minX, entry.minX);
        resident.minY = Math.min(resident.minY, entry.minY);
        resident.maxX = Math.max(resident.maxX, entry.maxX);
        resident.maxY = Math.max(resident.maxY, entry.maxY);
      }
    }
  }

  /** Copies modified atlas slots back to writable document tiles, respecting `directComputeCapacity()`. */
  async function storeTilesFromAtlas(
    depositTiles: readonly Pick<TileEntry, 'key' | 'slot' | 'minX' | 'minY' | 'maxX' | 'maxY'>[],
    commands: ReturnType<typeof commandBatch>
  ) {
    if (!depositTiles.length) {
      return;
    }

    const layer = host.layer();
    const capacity = Math.max(1, host.directComputeCapacity());
    for (let offset = 0; offset < depositTiles.length; offset += capacity) {
      const slice = depositTiles.slice(offset, offset + capacity);
      if (offset > 0) {
        // Flush earlier tile writes before acquiring the next eviction slice when cacheTiles is tiny.
        commands.flush();
      }

      const acquired = await host.acquireTiles(layer, slice, commands);
      for (let i = 0; i < slice.length; i++) {
        const entry = slice[i]!;
        const target = acquired[i]!;
        commands.encoder().copyBufferToTexture(
          { buffer: root.unwrap(tileAtlasBuffer!), offset: entry.slot * tileBytes, bytesPerRow: TILE_SIZE * 4 },
          { texture: root.unwrap(target.texture) },
          [TILE_SIZE, TILE_SIZE]
        );
        target.commit({
          x: entry.minX,
          y: entry.minY,
          width: entry.maxX - entry.minX,
          height: entry.maxY - entry.minY
        });
      }
    }
  }

  function ensureAtlasCapacity(neededTiles: number, neededPatterns: number) {
    let changed = !atlasGroup;
    if (neededTiles > tileAtlasCapacity) {
      // Allocate the full resident atlas on first use to avoid 4->8->16->32 resize evictions mid-stroke.
      const next = maxAtlasTiles;
      tileAtlasBuffer?.destroy();
      tileAtlasBuffer = createAtlasBuffer(root, next);
      tileAtlasCapacity = next;
      changed = true;
    }

    if (neededPatterns > patternAtlasCapacity) {
      const next = maxAtlasTiles;
      patternAtlasBuffer.destroy();
      patternAtlasBuffer = createAtlasBuffer(root, next);
      patternAtlasCapacity = next;
      changed = true;
    }

    if (changed) {
      atlasGroup = root.createBindGroup(atlasLayout, {
        tileAtlas: tileAtlasBuffer!,
        patternAtlas: patternAtlasBuffer,
        tileGrid: tileGridBuffer,
        dabs: dabsBuffer,
        params: paramsBuffer
      });
    }
  }

  function ensureWellBuffers() {
    if (wellReservoirBuffer && wellPickupBuffer) {
      return;
    }

    wellReservoirBuffer = createWellBuffer(root);
    wellPickupBuffer = createWellBuffer(root);
    mixerStepGroups = new WeakMap();
  }

  function ensureFullWellBuffers() {
    if (wellFullReservoirBuffer && wellFullPickupBuffer && wellResampleParamsBuffer) {
      return;
    }

    wellFullReservoirBuffer = createWellBuffer(root);
    wellFullPickupBuffer = createWellBuffer(root);
    wellResampleParamsBuffer = createResampleParamsBuffer(root);
  }

  function encodeResampleWell(
    encoder: GPUCommandEncoder,
    src: ReturnType<typeof createWellBuffer>,
    dst: ReturnType<typeof createWellBuffer>,
    srcSide: number,
    dstSide: number
  ) {
    wellResamplePipeline ??= root.createComputePipeline({ compute: resampleWellKernel });
    wellResampleParamsBuffer!.write(d.vec2u(srcSide, dstSide));
    const group = root.createBindGroup(resampleWellLayout, {
      src,
      dst,
      sides: wellResampleParamsBuffer!
    });
    const wgs = Math.ceil(dstSide / 16);
    wellResamplePipeline.with(encoder).with(group).dispatchWorkgroups(wgs, wgs);
  }

  function mixerWellSideFor(settings: AbrRasterSettings<Layer>) {
    const scale = settings.mixer?.pickupScale ?? 1;
    const effective = Math.ceil(settings.size * scale);
    if (effective <= 64) {
      return 64;
    }

    if (effective <= 128) {
      return 128;
    }

    return 256;
  }

  function ensureSmudgeBanks(
    neededW: number,
    neededH: number,
    prevW: number,
    prevH: number,
    preserveActive: boolean,
    commands: ReturnType<typeof commandBatch>
  ) {
    const curW = smudgeBanks?.[0].width ?? 0;
    const curH = smudgeBanks?.[0].height ?? 0;
    if (smudgeBanks && curW >= neededW && curH >= neededH) {
      return;
    }

    const width = Math.max(curW, neededW, 64);
    const height = Math.max(curH, neededH, 64);
    const oldBanks = smudgeBanks;
    const next0 = createSmudgeBank(root, width, height);
    const next1 = createSmudgeBank(root, width, height);
    if (oldBanks && preserveActive && prevW > 0 && prevH > 0) {
      const activeOld = oldBanks[smudgeFront]!;
      commands.encoder().copyTextureToTexture(
        { texture: root.unwrap(activeOld.texture) },
        { texture: root.unwrap(smudgeFront === 0 ? next0.texture : next1.texture) },
        [Math.min(prevW, activeOld.width), Math.min(prevH, activeOld.height)]
      );
      commands.flush();
    }

    oldBanks?.forEach((b) => b.texture.destroy());
    smudgeBanks = [next0, next1];
    smudgeWellGroups = [
      root.createBindGroup(smudgeWellLayout, { oldBank: next0.texture, newBank: next1.texture, sampler }),
      root.createBindGroup(smudgeWellLayout, { oldBank: next1.texture, newBank: next0.texture, sampler })
    ];
    smudgeDepositGroups = new WeakMap();
  }

  function uploadGrid(tiles: readonly TileEntry[], grid: GridExtent) {
    const count = grid.width * grid.height;
    for (let i = 0; i < count; i++) {
      gridData[i * 2] = -1;
      gridData[i * 2 + 1] = 0;
    }

    for (const entry of tiles) {
      const idx = (entry.ty - grid.minTy) * grid.width + (entry.tx - grid.minTx);
      gridData[idx * 2] = entry.slot;
      gridData[idx * 2 + 1] = (entry.patternSlot + 1) | (entry.writable ? writableFlag : 0);
    }

    device.queue.writeBuffer(root.unwrap(tileGridBuffer), 0, gridData, 0, count * 2);
  }

  function writeParams(settings: AbrRasterSettings<Layer>, grid: GridExtent, isMixer: boolean, wellSide = 256) {
    const v = settings.values;
    paramsBuffer.write({
      grid: d.vec4i(grid.minTx, grid.minTy, grid.width, grid.height),
      flags: d.vec4f(
        Number(settings.alphaLock ?? false),
        Number(settings.mixing === 'linear'),
        Math.max(0, paintModes.findIndex((mode) => mode === (settings.blendMode ?? 'Nrml'))),
        settings.compositeOpacity ?? 1
      ),
      effects: d.vec4f(
        Number(!!(v.useTexture && settings.pattern)),
        Number(v.texture.eachTip),
        Number(v.useNoise),
        Number(usesPencilCoverage(v.tool))
      ),
      tone: d.vec4f(
        Number(v.texture.invert),
        v.texture.brightness,
        v.texture.contrast,
        blendModeId(v.texture.mode)
      ),
      extra: d.vec4f(v.texture.depth / 100, settings.tipLodBias ?? 0, Number(isMixer), wellSide)
    });
  }

  function uploadDabs(planned: readonly PreparedDab[], isMixer: boolean) {
    for (let i = 0; i < planned.length; i++) {
      const item = planned[i]!;
      const at = i * dabFloatsStride;
      const data = item.dab.abr?.data;
      const ratio = item.dab.abr?.spacingRatio ?? 1;
      const rawFlow = item.dab.flow;
      const depositFlow = isMixer && ratio > 1 ? 1 - (1 - Math.min(1, rawFlow)) ** ratio : (data?.[8] ?? rawFlow);
      const spacingRatio = isMixer && ratio > 1 ? ratio : (data?.[15] ?? 1);

      // bounds
      dabFloats[at] = item.dab.x;
      dabFloats[at + 1] = item.dab.y;
      dabFloats[at + 2] = data?.[2] ?? item.radius;
      dabFloats[at + 3] = data?.[3] ?? item.radius;
      // transform
      dabFloats[at + 4] = data?.[4] ?? 1;
      dabFloats[at + 5] = data?.[5] ?? 0;
      dabFloats[at + 6] = data?.[6] ?? 1;
      dabFloats[at + 7] = data?.[7] ?? 1;
      // dynamics
      dabFloats[at + 8] = depositFlow;
      dabFloats[at + 9] = data?.[9] ?? 1;
      dabFloats[at + 10] = data?.[10] ?? 1;
      dabFloats[at + 11] = data?.[11] ?? 0;
      // color
      dabFloats[at + 12] = data?.[12] ?? 0;
      dabFloats[at + 13] = data?.[13] ?? 0;
      dabFloats[at + 14] = data?.[14] ?? 0;
      dabFloats[at + 15] = spacingRatio;
      // region
      dabFloats[at + 16] = item.region.x;
      dabFloats[at + 17] = item.region.y;
      dabFloats[at + 18] = item.region.width;
      dabFloats[at + 19] = item.region.height;
      // box (i32)
      dabInts[at + 20] = item.box.minX;
      dabInts[at + 21] = item.box.minY;
      dabInts[at + 22] = item.box.maxX;
      dabInts[at + 23] = item.box.maxY;
      // clip
      dabFloats[at + 24] = item.clip[0];
      dabFloats[at + 25] = item.clip[1];
      dabFloats[at + 26] = item.clip[2];
      dabFloats[at + 27] = item.clip[3];
      // toolA
      if (isMixer) {
        dabFloats[at + 28] = item.wet;
        dabFloats[at + 29] = item.mix;
        dabFloats[at + 30] = item.exchange;
        dabFloats[at + 31] = rawFlow;
        // toolB
        dabFloats[at + 32] = item.available;
        dabFloats[at + 33] = item.solid[0];
        dabFloats[at + 34] = item.solid[1];
        dabFloats[at + 35] = item.solid[2];
        // toolC
        dabFloats[at + 36] = 0;
        dabFloats[at + 37] = 0;
        dabFloats[at + 38] = 0;
        dabFloats[at + 39] = item.solid[3];
      } else {
        dabFloats[at + 28] = item.prevRegionW;
        dabFloats[at + 29] = item.prevRegionH;
        dabFloats[at + 30] = item.carryStrength;
        dabFloats[at + 31] = item.depositStrength;
        // toolB
        dabFloats[at + 32] = item.wellW;
        dabFloats[at + 33] = item.wellH;
        dabFloats[at + 34] = item.prevWellW;
        dabFloats[at + 35] = item.prevWellH;
        // toolC
        dabFloats[at + 36] = item.seed[0];
        dabFloats[at + 37] = item.seed[1];
        dabFloats[at + 38] = item.seed[2];
        dabFloats[at + 39] = item.seed[3];
      }
    }

    device.queue.writeBuffer(root.unwrap(dabsBuffer), 0, dabUpload, 0, planned.length * dabByteSize);
  }

  function collectDepositTiles(dab: Dab) {
    const r = dab.radius + 1;
    const minTx = Math.floor((dab.x - r) / TILE_SIZE);
    const maxTx = Math.floor((dab.x + r) / TILE_SIZE);
    const minTy = Math.floor((dab.y - r) / TILE_SIZE);
    const maxTy = Math.floor((dab.y + r) / TILE_SIZE);
    const out: { key: string; tx: number; ty: number; bounds: { x: number; y: number; width: number; height: number } }[] = [];
    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        const key = `${tx},${ty}`;
        if (!host.allowsTile(key)) {
          continue;
        }

        const bounds = directStampBounds(dab, tx, ty);
        if (bounds) {
          out.push({ key, tx, ty, bounds });
        }
      }
    }

    return out;
  }
}

type ResidentAtlasSlot = {
  key: string;
  tx: number;
  ty: number;
  slot: number;
  patternSlot: number;
  dirty: boolean;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
};

type TileEntry = {
  key: string;
  tx: number;
  ty: number;
  slot: number;
  patternSlot: number;
  writable: boolean;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  dabIndices: number[];
};

type GridExtent = { minTx: number; minTy: number; width: number; height: number };

type PreparedDab = {
  dab: Dab;
  radius: number;
  region: { x: number; y: number; width: number; height: number };
  box: { minX: number; minY: number; maxX: number; maxY: number };
  clip: readonly [number, number, number, number];
  wet: number;
  mix: number;
  exchange: number;
  available: number;
  solid: readonly [number, number, number, number];
  wellW: number;
  wellH: number;
  prevWellW: number;
  prevWellH: number;
  prevRegionW: number;
  prevRegionH: number;
  carryStrength: number;
  depositStrength: number;
  seed: readonly [number, number, number, number];
  deposit: boolean;
};

type SmudgeBank = ReturnType<typeof createSmudgeBank>;

function createAtlasBuffer(root: TgpuRoot, tileCount: number) {
  return root.createBuffer(d.arrayOf(d.u32, tileCount * TILE_SIZE * TILE_SIZE)).$usage('storage');
}

function createWellBuffer(root: TgpuRoot) {
  return root.createBuffer(d.arrayOf(d.vec2u, 256 * 256)).$usage('storage');
}

function createResampleParamsBuffer(root: TgpuRoot) {
  return root.createBuffer(d.vec2u).$usage('uniform');
}

function createSmudgeBank(root: TgpuRoot, width: number, height: number) {
  const texture = root.createTexture({ size: [width, height], format: 'rgba8unorm' }).$usage('sampled', 'storage');
  return { texture, width, height };
}

function unionDabBox(
  tiles: readonly { tx: number; ty: number; bounds: { x: number; y: number; width: number; height: number } }[]
) {
  if (!tiles.length) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const t of tiles) {
    const ox = t.tx * TILE_SIZE;
    const oy = t.ty * TILE_SIZE;
    minX = Math.min(minX, ox + t.bounds.x);
    minY = Math.min(minY, oy + t.bounds.y);
    maxX = Math.max(maxX, ox + t.bounds.x + t.bounds.width);
    maxY = Math.max(maxY, oy + t.bounds.y + t.bounds.height);
  }

  return { minX, minY, maxX, maxY };
}

function hexColor(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16) / 255,
    parseInt(hex.slice(3, 5), 16) / 255,
    parseInt(hex.slice(5, 7), 16) / 255
  ];
}

const tileBytes = TILE_SIZE * TILE_SIZE * 4;
const maxAtlasTiles = 32;
const maxGridCells = 256;
const maxWetChunkDabs = 256;
const maxDryChunkDabs = 512;
const maxTileDabRefs = 4096;
const writableFlag = 0x40000000;
const patternSlotMask = 0x3fffffff;
const dissolveMode = paintModes.indexOf('Dslv');

const RetouchParams = d.struct({
  grid: d.vec4i,
  flags: d.vec4f,
  effects: d.vec4f,
  tone: d.vec4f,
  extra: d.vec4f
});

const RetouchDab = d.struct({
  bounds: d.vec4f,
  transform: d.vec4f,
  dynamics: d.vec4f,
  color: d.vec4f,
  region: d.vec4f,
  box: d.vec4i,
  clip: d.vec4f,
  toolA: d.vec4f,
  toolB: d.vec4f,
  toolC: d.vec4f
});

const DryTileDispatch = d.struct({
  tile: d.vec4i,
  range: d.vec4i,
  limit: d.vec4i
});

const dabByteSize = d.sizeOf(RetouchDab);
const dabFloatsStride = dabByteSize / 4;

const atlasLayout = tgpu.bindGroupLayout({
  tileAtlas: { storage: d.arrayOf(d.u32), access: 'mutable' },
  patternAtlas: { storage: d.arrayOf(d.u32), access: 'readonly' },
  tileGrid: { storage: d.arrayOf(d.vec2i), access: 'readonly' },
  dabs: { storage: d.arrayOf(RetouchDab), access: 'readonly' },
  params: { uniform: RetouchParams }
});

const indexLayout = tgpu.bindGroupLayout({
  index: { uniform: d.u32 }
});

const dryLayout = tgpu.bindGroupLayout({
  dispatches: { storage: d.arrayOf(DryTileDispatch), access: 'readonly' },
  tileDabs: { storage: d.arrayOf(d.u32), access: 'readonly' },
  tip: { texture: d.texture2d() },
  sampler: { sampler: 'filtering' }
});

const mixerStepLayout = tgpu.bindGroupLayout({
  reservoir: { storage: d.arrayOf(d.vec2u), access: 'mutable' },
  pickup: { storage: d.arrayOf(d.vec2u), access: 'mutable' },
  tip: { texture: d.texture2d() },
  sampler: { sampler: 'filtering' }
});

const resampleWellLayout = tgpu.bindGroupLayout({
  src: { storage: d.arrayOf(d.vec2u), access: 'readonly' },
  dst: { storage: d.arrayOf(d.vec2u), access: 'mutable' },
  sides: { uniform: d.vec2u }
});

const smudgeWellLayout = tgpu.bindGroupLayout({
  oldBank: { texture: d.texture2d() },
  newBank: { storageTexture: d.textureStorage2d('rgba8unorm', 'write-only') },
  sampler: { sampler: 'filtering' }
});

const smudgeDepositLayout = tgpu.bindGroupLayout({
  bank: { texture: d.texture2d() },
  tip: { texture: d.texture2d() },
  sampler: { sampler: 'filtering' }
});

const TipSample = d.struct({
  inside: d.f32,
  uv: d.vec2f,
  lod: d.f32
});

const DepositEval = d.struct({
  alpha: d.f32,
  color: d.vec3f
});

/** Computes tip UV and isotropic mip LOD matching hardware `vertex` + `textureSampleBias(..., 0)`. */
function computeTipSample(docPx: number, docPy: number, bounds: d.v4f, transform: d.v4f, texSize: d.v2f) {
  'use gpu';
  const px = d.f32(docPx) + 0.5;
  const py = d.f32(docPy) + 0.5;
  const dx = px - bounds.x;
  const dy = py - bounds.y;
  const localX = dx * transform.x + dy * transform.y;
  const localY = -dx * transform.y + dy * transform.x;
  const halfX = std.max(0.00001, bounds.z);
  const halfY = std.max(0.00001, bounds.w);
  const cornerX = localX / halfX;
  const cornerY = localY / halfY;
  const inside = std.select(d.f32(0), d.f32(1), std.abs(cornerX) <= 1 && std.abs(cornerY) <= 1);
  const uv = d.vec2f(cornerX * transform.z * 0.5 + 0.5, cornerY * transform.w * 0.5 + 0.5);
  const scaleX = texSize.x / (2 * halfX);
  const scaleY = texSize.y / (2 * halfY);
  const ddxSq = scaleX * scaleX * transform.x * transform.x + scaleY * scaleY * transform.y * transform.y;
  const ddySq = scaleX * scaleX * transform.y * transform.y + scaleY * scaleY * transform.x * transform.x;
  const lod = std.max(d.f32(0), 0.5 * std.log2(std.max(0.000001, std.max(ddxSq, ddySq))));
  return TipSample({ inside, uv, lod });
}

/** Evaluates stamp effects, rgba8unorm intermediate rounding, stroke-wide texture and dissolve identically to `directFragment`. */
function evaluateDeposit(
  rawTip: number,
  tx: number,
  ty: number,
  localPx: number,
  localPy: number,
  patternSample: number,
  dynamics: d.v4f,
  dabColor: d.v4f
) {
  'use gpu';
  const p = atlasLayout.$.params;
  const originX = d.f32((tx * 256) % 65536);
  const originY = d.f32((ty * 256) % 65536);
  const posX = d.f32(localPx) + 0.5;
  const posY = d.f32(localPy) + 0.5;
  let tipped = d.f32(rawTip);
  if (p.effects.z > 0) {
    const random = grain(posX + originX, posY + originY, dynamics.w);
    tipped = brushNoise(tipped, random);
  }

  if (p.effects.x > 0 && p.effects.y > 0) {
    const tone = textureTone(patternSample, p.tone.x, p.tone.y, p.tone.z);
    tipped = textureCoverage(tipped, tone, p.tone.w, dynamics.z);
  }

  if (p.effects.w > 0) {
    tipped = d.f32(pencilCoverage(tipped));
  }

  const coverage = spacingCoverage(tipped, dynamics.x, dabColor.w);
  const flow = coverage * dynamics.x;
  const maskA = (tipped + coverage) * 0.5 * dynamics.y;
  const paint = std.unpack4x8unorm(std.pack4x8unorm(d.vec4f(std.mul(dabColor.rgb, flow), flow)));
  const mask = std.unpack4x8unorm(std.pack4x8unorm(d.vec4f(coverage, std.select(d.f32(0), dynamics.y, coverage > 0), 0, maskA)));

  let alpha = d.f32(paint.a);
  if (p.effects.x > 0 && p.effects.y === 0) {
    const tone = textureTone(patternSample, p.tone.x, p.tone.y, p.tone.z);
    alpha = textureCoverage(alpha, tone, p.tone.w, p.extra.x);
  }

  if (p.effects.w > 0) {
    alpha = d.f32(pencilCoverage(alpha));
  }

  alpha = std.min(alpha, mask.a) * p.flags.w;
  if (p.flags.z === d.f32(dissolveMode)) {
    const noise = grain(posX + originX, posY + originY, 13.75);
    alpha = std.select(d.f32(0), d.f32(1), noise < alpha);
  }

  const color = std.div(paint.rgb, std.max(0.00001, paint.a));
  return DepositEval({ alpha, color });
}

/** Samples one tile from `tileAtlas` using the same tile-clamped bilinear mapping as `canvasPickup`. */
function sampleTileAtlas(docX: number, docY: number, linear: boolean): d.v4f {
  'use gpu';
  const tx = d.i32(std.floor(docX / 256));
  const ty = d.i32(std.floor(docY / 256));
  const g = atlasLayout.$.params.grid;
  const gx = tx - g.x;
  const gy = ty - g.y;
  if (gx < 0 || gy < 0 || gx >= g.z || gy >= g.w) {
    return d.vec4f(0);
  }

  const slot = atlasLayout.$.tileGrid[d.u32(gy * g.z + gx)]!.x;
  if (slot < 0) {
    return d.vec4f(0);
  }

  const lx = docX - d.f32(tx * 256) - 0.5;
  const ly = docY - d.f32(ty * 256) - 0.5;
  const x0 = std.clamp(d.i32(std.floor(lx)), 0, 255);
  const y0 = std.clamp(d.i32(std.floor(ly)), 0, 255);
  const x1 = std.clamp(x0 + 1, 0, 255);
  const y1 = std.clamp(y0 + 1, 0, 255);
  const fx = std.clamp(lx - d.f32(x0), d.f32(0), d.f32(1));
  const fy = std.clamp(ly - d.f32(y0), d.f32(0), d.f32(1));
  const base = d.u32(slot) * d.u32(65536);
  let c00 = std.unpack4x8unorm(atlasLayout.$.tileAtlas[base + d.u32(y0 * 256 + x0)]!);
  let c10 = std.unpack4x8unorm(atlasLayout.$.tileAtlas[base + d.u32(y0 * 256 + x1)]!);
  let c01 = std.unpack4x8unorm(atlasLayout.$.tileAtlas[base + d.u32(y1 * 256 + x0)]!);
  let c11 = std.unpack4x8unorm(atlasLayout.$.tileAtlas[base + d.u32(y1 * 256 + x1)]!);
  if (linear) {
    c00 = decodePremultiplied(c00);
    c10 = decodePremultiplied(c10);
    c01 = decodePremultiplied(c01);
    c11 = decodePremultiplied(c11);
    return encodePremultiplied(std.mix(std.mix(c00, c10, fx), std.mix(c01, c11, fx), fy));
  }

  return std.mix(std.mix(c00, c10, fx), std.mix(c01, c11, fx), fy);
}

/** Unpacks an IEEE binary16 pixel (`rgba16float`) stored in `vec2<u32>`. */
function unpackF16Pixel(word: d.v2u): d.v4f {
  'use gpu';
  const rg = std.unpack2x16float(word.x);
  const ba = std.unpack2x16float(word.y);
  return d.vec4f(rg.x, rg.y, ba.x, ba.y);
}

/** Packs a color into exact IEEE binary16 `rgba16float` byte layout (`vec2<u32>`). */
function packF16Pixel(color: d.v4f): d.v2u {
  'use gpu';
  return d.vec2u(std.pack2x16float(color.xy), std.pack2x16float(color.zw));
}

/** Tile-batched dry solid Mixer deposit: accumulates up to 512 dabs per pixel in registers.
 * Group assignment order: 0 = atlasLayout, 1 = dryLayout, 2 = indexLayout.
 */
const dryMixerDepositKernel = tgpu.computeFn({
  workgroupSize: [8, 8],
  in: { gid: d.builtin.globalInvocationId }
})(({ gid }) => {
  'use gpu';
  const p = atlasLayout.$.params;
  const disp = dryLayout.$.dispatches[indexLayout.$.index]!;
  const lx = disp.range.z + d.i32(gid.x);
  const ly = disp.range.w + d.i32(gid.y);
  if (lx >= disp.limit.x || ly >= disp.limit.y) {
    return;
  }

  const tileSlot = disp.tile.x;
  const patternSlot = disp.tile.y;
  const tx = disp.tile.z;
  const ty = disp.tile.w;
  const docPx = tx * 256 + lx;
  const docPy = ty * 256 + ly;
  const pixelOffset = d.u32(ly * 256 + lx);
  const atlasIdx = d.u32(tileSlot) * d.u32(65536) + pixelOffset;

  let patternSample = d.f32(1);
  if (patternSlot >= 0) {
    const word = atlasLayout.$.patternAtlas[d.u32(patternSlot) * d.u32(65536) + pixelOffset]!;
    patternSample = d.f32(word & d.u32(255)) / 255;
  }

  let dst = std.unpack4x8unorm(atlasLayout.$.tileAtlas[atlasIdx]!);
  let modified = false;
  const texSize = d.vec2f(std.textureDimensions(dryLayout.$.tip));
  const dabStart = d.u32(disp.range.x);
  const dabCount = d.u32(disp.range.y);

  for (let k = d.u32(0); k < dabCount; k++) {
    const dab = atlasLayout.$.dabs[dryLayout.$.tileDabs[dabStart + k]!]!;
    if (docPx < dab.box.x || docPx >= dab.box.z || docPy < dab.box.y || docPy >= dab.box.w) {
      continue;
    }

    const sample = computeTipSample(docPx, docPy, dab.bounds, dab.transform, texSize);
    if (sample.inside <= 0) {
      continue;
    }

    const rawTip = std.textureSampleLevel(dryLayout.$.tip, dryLayout.$.sampler, sample.uv, sample.lod).r;
    const evaluated = evaluateDeposit(rawTip, tx, ty, lx, ly, patternSample, dab.dynamics, dab.color);
    if (evaluated.alpha <= 0) {
      continue;
    }

    const picked = d.vec4f(dab.toolB.y, dab.toolB.z, dab.toolB.w, dab.toolC.w);
    let next = mixerComposite(dst, picked, evaluated.alpha);
    if (p.flags.x > 0) {
      next = lockAlpha(dst, next);
    }

    dst = std.unpack4x8unorm(std.pack4x8unorm(next));
    modified = true;
  }

  if (modified) {
    atlasLayout.$.tileAtlas[atlasIdx] = std.pack4x8unorm(dst);
  }
});

/** Bilinearly resamples an f16 well buffer between `sides.x` and `sides.y` once at stroke start/end. */
const resampleWellKernel = tgpu.computeFn({
  workgroupSize: [16, 16],
  in: { gid: d.builtin.globalInvocationId }
})(({ gid }) => {
  'use gpu';
  const sides = resampleWellLayout.$.sides;
  const srcSide = sides.x;
  const dstSide = sides.y;
  if (gid.x >= dstSide || gid.y >= dstSide) {
    return;
  }

  const srcSideF = d.f32(srcSide);
  const dstSideF = d.f32(dstSide);
  const maxCoord = d.i32(srcSide) - 1;
  const posX = std.clamp(((d.f32(gid.x) + 0.5) / dstSideF) * srcSideF - 0.5, d.f32(0), d.f32(maxCoord));
  const posY = std.clamp(((d.f32(gid.y) + 0.5) / dstSideF) * srcSideF - 0.5, d.f32(0), d.f32(maxCoord));
  const x0 = d.i32(std.floor(posX));
  const y0 = d.i32(std.floor(posY));
  const x1 = std.min(maxCoord, x0 + 1);
  const y1 = std.min(maxCoord, y0 + 1);
  const fx = posX - d.f32(x0);
  const fy = posY - d.f32(y0);
  const c00 = unpackF16Pixel(resampleWellLayout.$.src[d.u32(y0) * srcSide + d.u32(x0)]!);
  const c10 = unpackF16Pixel(resampleWellLayout.$.src[d.u32(y0) * srcSide + d.u32(x1)]!);
  const c01 = unpackF16Pixel(resampleWellLayout.$.src[d.u32(y1) * srcSide + d.u32(x0)]!);
  const c11 = unpackF16Pixel(resampleWellLayout.$.src[d.u32(y1) * srcSide + d.u32(x1)]!);
  const out = std.mix(std.mix(c00, c10, fx), std.mix(c01, c11, fx), fy);
  resampleWellLayout.$.dst[gid.y * dstSide + gid.x] = packF16Pixel(out);
});

/** In-place adaptive-resolution Mixer reservoir/pickup well update reading directly from `tileAtlas`.
 * Group assignment order: 0 = atlasLayout, 1 = mixerStepLayout, 2 = indexLayout.
 */
const mixerWellKernel = tgpu.computeFn({
  workgroupSize: [16, 16],
  in: { gid: d.builtin.globalInvocationId }
})(({ gid }) => {
  'use gpu';
  const wellSideF = atlasLayout.$.params.extra.w;
  const wellSide = d.u32(wellSideF);
  if (gid.x >= wellSide || gid.y >= wellSide) {
    return;
  }

  const idx = gid.y * wellSide + gid.x;
  const oldReservoir = unpackF16Pixel(mixerStepLayout.$.reservoir[idx]!);
  const oldPickup = unpackF16Pixel(mixerStepLayout.$.pickup[idx]!);
  const dab = atlasLayout.$.dabs[indexLayout.$.index]!;
  const controls = dab.toolA;
  if (controls.x <= 0) {
    // Dry non-uniform mixer: uptake is zero so canvas is never sampled and reservoir stays unchanged.
    const retention = 1 - controls.w * controls.z;
    mixerStepLayout.$.pickup[idx] = packF16Pixel(std.mul(oldPickup, retention));
    return;
  }

  const uv = d.vec2f((d.f32(gid.x) + 0.5) / wellSideF, (d.f32(gid.y) + 0.5) / wellSideF);
  const docX = dab.region.x + uv.x * dab.region.z;
  const docY = dab.region.y + uv.y * dab.region.w;
  const canvas = sampleTileAtlas(docX, docY, false);
  const nextPickup = mixerPickup(oldPickup, canvas, controls);
  const nextReservoir = mixerReservoir(oldReservoir, nextPickup, controls);
  mixerStepLayout.$.reservoir[idx] = packF16Pixel(nextReservoir);
  mixerStepLayout.$.pickup[idx] = packF16Pixel(nextPickup);
});

/** Wet Mixer deposit reading directly from `wellReservoir`/`wellPickup` and updating `tileAtlas` in place.
 * Group assignment order: 0 = atlasLayout, 1 = mixerStepLayout, 2 = indexLayout.
 */
const mixerDepositKernel = tgpu.computeFn({
  workgroupSize: [8, 8],
  in: { gid: d.builtin.globalInvocationId }
})(({ gid }) => {
  'use gpu';
  const p = atlasLayout.$.params;
  const texSize = d.vec2f(std.textureDimensions(mixerStepLayout.$.tip));
  const dab = atlasLayout.$.dabs[indexLayout.$.index]!;
  const docPx = dab.box.x + d.i32(gid.x);
  const docPy = dab.box.y + d.i32(gid.y);
  if (docPx >= dab.box.z || docPy >= dab.box.w) {
    return;
  }

  // Reject pixels outside the rotated tip quad before loading tileGrid or computing mip LOD.
  const dx = d.f32(docPx) + 0.5 - dab.bounds.x;
  const dy = d.f32(docPy) + 0.5 - dab.bounds.y;
  const localX = dx * dab.transform.x + dy * dab.transform.y;
  const localY = -dx * dab.transform.y + dy * dab.transform.x;
  const halfX = std.max(0.00001, dab.bounds.z);
  const halfY = std.max(0.00001, dab.bounds.w);
  const cornerX = localX / halfX;
  const cornerY = localY / halfY;
  if (std.abs(cornerX) > 1 || std.abs(cornerY) > 1) {
    return;
  }

  const tx = d.i32(std.floor(d.f32(docPx) / 256));
  const ty = d.i32(std.floor(d.f32(docPy) / 256));
  const gx = tx - p.grid.x;
  const gy = ty - p.grid.y;
  if (gx < 0 || gy < 0 || gx >= p.grid.z || gy >= p.grid.w) {
    return;
  }

  const cell = atlasLayout.$.tileGrid[d.u32(gy * p.grid.z + gx)]!;
  if (cell.x < 0 || (cell.y & writableFlag) === 0) {
    return;
  }

  const uv = d.vec2f(cornerX * dab.transform.z * 0.5 + 0.5, cornerY * dab.transform.w * 0.5 + 0.5);
  const scaleX = texSize.x / (2 * halfX);
  const scaleY = texSize.y / (2 * halfY);
  const ddxSq = scaleX * scaleX * dab.transform.x * dab.transform.x + scaleY * scaleY * dab.transform.y * dab.transform.y;
  const ddySq = scaleX * scaleX * dab.transform.y * dab.transform.y + scaleY * scaleY * dab.transform.x * dab.transform.x;
  const lod = std.max(d.f32(0), 0.5 * std.log2(std.max(0.000001, std.max(ddxSq, ddySq))));

  const lx = docPx - tx * 256;
  const ly = docPy - ty * 256;
  const pixelOffset = d.u32(ly * 256 + lx);
  const patternSlot = (cell.y & patternSlotMask) - 1;
  let patternSample = d.f32(1);
  if (patternSlot >= 0) {
    const word = atlasLayout.$.patternAtlas[d.u32(patternSlot) * d.u32(65536) + pixelOffset]!;
    patternSample = d.f32(word & d.u32(255)) / 255;
  }

  const rawTip = std.textureSampleLevel(mixerStepLayout.$.tip, mixerStepLayout.$.sampler, uv, lod).r;
  if (rawTip <= 0) {
    return;
  }

  const evaluated = evaluateDeposit(rawTip, tx, ty, lx, ly, patternSample, dab.dynamics, dab.color);
  if (evaluated.alpha <= 0) {
    return;
  }

  const pickupUv = d.vec2f(
    (d.f32(docPx) + 0.5 - dab.region.x) / dab.region.z,
    (d.f32(docPy) + 0.5 - dab.region.y) / dab.region.w
  );
  if (pickupUv.x < dab.clip.x || pickupUv.y < dab.clip.y || pickupUv.x > dab.clip.z || pickupUv.y > dab.clip.w) {
    return;
  }

  const wellSideF = p.extra.w;
  const wellSide = d.i32(wellSideF);
  const maxWell = wellSide - 1;
  const pos = std.clamp(std.sub(std.mul(pickupUv, wellSideF), d.vec2f(0.5)), d.vec2f(0), d.vec2f(d.f32(maxWell)));
  const x0 = d.i32(std.floor(pos.x));
  const y0 = d.i32(std.floor(pos.y));
  const x1 = std.min(maxWell, x0 + 1);
  const y1 = std.min(maxWell, y0 + 1);
  const fx = pos.x - d.f32(x0);
  const fy = pos.y - d.f32(y0);
  const i00 = d.u32(y0 * wellSide + x0);
  const i10 = d.u32(y0 * wellSide + x1);
  const i01 = d.u32(y1 * wellSide + x0);
  const i11 = d.u32(y1 * wellSide + x1);

  const wet = dab.toolA.x;
  const mix = dab.toolA.y;
  const available = dab.toolB.x;
  const needReservoir = wet <= 0 || (available > 0 && mix < 1);
  let res = d.vec4f(0);
  if (needReservoir) {
    res = std.mix(
      std.mix(unpackF16Pixel(mixerStepLayout.$.reservoir[i00]!), unpackF16Pixel(mixerStepLayout.$.reservoir[i10]!), fx),
      std.mix(unpackF16Pixel(mixerStepLayout.$.reservoir[i01]!), unpackF16Pixel(mixerStepLayout.$.reservoir[i11]!), fx),
      fy
    );
  }

  let pkp = d.vec4f(0);
  if (wet > 0) {
    pkp = std.mix(
      std.mix(unpackF16Pixel(mixerStepLayout.$.pickup[i00]!), unpackF16Pixel(mixerStepLayout.$.pickup[i10]!), fx),
      std.mix(unpackF16Pixel(mixerStepLayout.$.pickup[i01]!), unpackF16Pixel(mixerStepLayout.$.pickup[i11]!), fx),
      fy
    );
  }

  const picked = mixerPaint(res, pkp, wet, mix, available);
  const atlasIdx = d.u32(cell.x) * d.u32(65536) + pixelOffset;
  const base = std.unpack4x8unorm(atlasLayout.$.tileAtlas[atlasIdx]!);
  let result = mixerComposite(base, picked, evaluated.alpha);
  if (p.flags.x > 0) {
    result = lockAlpha(base, result);
  }

  atlasLayout.$.tileAtlas[atlasIdx] = std.pack4x8unorm(result);
});

/** Smudge carry bank update reading canvas directly from `tileAtlas` and ping-ponging `rgba8unorm` banks.
 * Group assignment order: 0 = atlasLayout, 1 = indexLayout, 2 = smudgeWellLayout.
 */
const smudgeWellKernel = tgpu.computeFn({
  workgroupSize: [16, 16],
  in: { gid: d.builtin.globalInvocationId }
})(({ gid }) => {
  'use gpu';
  const dab = atlasLayout.$.dabs[indexLayout.$.index]!;
  const wellW = d.u32(dab.toolB.x);
  const wellH = d.u32(dab.toolB.y);
  if (gid.x >= wellW || gid.y >= wellH) {
    return;
  }

  const linear = atlasLayout.$.params.flags.y > 0;
  const uv = d.vec2f((d.f32(gid.x) + 0.5) / dab.toolB.x, (d.f32(gid.y) + 0.5) / dab.toolB.y);
  const docX = dab.region.x + uv.x * dab.region.z;
  const docY = dab.region.y + uv.y * dab.region.w;
  const canvas = std.unpack4x8unorm(std.pack4x8unorm(sampleTileAtlas(docX, docY, linear)));
  const carryStrength = dab.toolA.z;
  let out = d.vec4f(canvas);

  if (carryStrength > 0) {
    if (dab.toolC.w > 0) {
      out = smudgeCarry(canvas, dab.toolC, carryStrength, linear);
    } else if (
      dab.region.z === dab.toolA.x &&
      dab.region.w === dab.toolA.y &&
      dab.toolB.x === dab.toolB.z &&
      dab.toolB.y === dab.toolB.w
    ) {
      const previous = std.textureLoad(smudgeWellLayout.$.oldBank, d.vec2i(gid.xy), 0);
      out = smudgeCarry(canvas, previous, carryStrength, linear);
    } else {
      const oldUv = std.add(
        std.mul(std.sub(uv, d.vec2f(0.5)), d.vec2f(dab.region.z / dab.toolA.x, dab.region.w / dab.toolA.y)),
        d.vec2f(0.5)
      );
      if (oldUv.x >= 0 && oldUv.y >= 0 && oldUv.x <= 1 && oldUv.y <= 1) {
        const oldSize = d.vec2f(dab.toolB.z, dab.toolB.w);
        const prevUv = std.div(
          std.clamp(std.mul(oldUv, oldSize), d.vec2f(0.5), std.sub(oldSize, d.vec2f(0.5))),
          d.vec2f(std.textureDimensions(smudgeWellLayout.$.oldBank))
        );
        const previous = sampleMixing(smudgeWellLayout.$.oldBank, smudgeWellLayout.$.sampler, prevUv, linear);
        out = smudgeCarry(canvas, previous, carryStrength, linear);
      }
    }
  }

  std.textureStore(smudgeWellLayout.$.newBank, d.vec2i(gid.xy), out);
});

/** Smudge deposit reading the updated carry bank texture and updating `tileAtlas` in place.
 * Group assignment order: 0 = atlasLayout, 1 = indexLayout, 2 = smudgeDepositLayout.
 */
const smudgeDepositKernel = tgpu.computeFn({
  workgroupSize: [8, 8],
  in: { gid: d.builtin.globalInvocationId }
})(({ gid }) => {
  'use gpu';
  const dab = atlasLayout.$.dabs[indexLayout.$.index]!;
  const docPx = dab.box.x + d.i32(gid.x);
  const docPy = dab.box.y + d.i32(gid.y);
  if (docPx >= dab.box.z || docPy >= dab.box.w) {
    return;
  }

  // Reject pixels outside the rotated tip quad before loading tileGrid or computing mip LOD.
  const dx = d.f32(docPx) + 0.5 - dab.bounds.x;
  const dy = d.f32(docPy) + 0.5 - dab.bounds.y;
  const localX = dx * dab.transform.x + dy * dab.transform.y;
  const localY = -dx * dab.transform.y + dy * dab.transform.x;
  const halfX = std.max(0.00001, dab.bounds.z);
  const halfY = std.max(0.00001, dab.bounds.w);
  const cornerX = localX / halfX;
  const cornerY = localY / halfY;
  if (std.abs(cornerX) > 1 || std.abs(cornerY) > 1) {
    return;
  }

  const p = atlasLayout.$.params;
  const tx = d.i32(std.floor(d.f32(docPx) / 256));
  const ty = d.i32(std.floor(d.f32(docPy) / 256));
  const gx = tx - p.grid.x;
  const gy = ty - p.grid.y;
  if (gx < 0 || gy < 0 || gx >= p.grid.z || gy >= p.grid.w) {
    return;
  }

  const cell = atlasLayout.$.tileGrid[d.u32(gy * p.grid.z + gx)]!;
  if (cell.x < 0 || (cell.y & writableFlag) === 0) {
    return;
  }

  const texSize = d.vec2f(std.textureDimensions(smudgeDepositLayout.$.tip));
  const uv = d.vec2f(cornerX * dab.transform.z * 0.5 + 0.5, cornerY * dab.transform.w * 0.5 + 0.5);
  const scaleX = texSize.x / (2 * halfX);
  const scaleY = texSize.y / (2 * halfY);
  const ddxSq = scaleX * scaleX * dab.transform.x * dab.transform.x + scaleY * scaleY * dab.transform.y * dab.transform.y;
  const ddySq = scaleX * scaleX * dab.transform.y * dab.transform.y + scaleY * scaleY * dab.transform.x * dab.transform.x;
  const lod = std.max(d.f32(0), 0.5 * std.log2(std.max(0.000001, std.max(ddxSq, ddySq))));

  const lx = docPx - tx * 256;
  const ly = docPy - ty * 256;
  const pixelOffset = d.u32(ly * 256 + lx);
  const patternSlot = (cell.y & patternSlotMask) - 1;
  let patternSample = d.f32(1);
  if (patternSlot >= 0) {
    const word = atlasLayout.$.patternAtlas[d.u32(patternSlot) * d.u32(65536) + pixelOffset]!;
    patternSample = d.f32(word & d.u32(255)) / 255;
  }

  const rawTip = std.textureSampleLevel(smudgeDepositLayout.$.tip, smudgeDepositLayout.$.sampler, uv, lod).r;
  if (rawTip <= 0) {
    return;
  }

  const evaluated = evaluateDeposit(rawTip, tx, ty, lx, ly, patternSample, dab.dynamics, dab.color);
  if (evaluated.alpha <= 0) {
    return;
  }

  const pickupUv = d.vec2f(
    (d.f32(docPx) + 0.5 - dab.region.x) / dab.region.z,
    (d.f32(docPy) + 0.5 - dab.region.y) / dab.region.w
  );
  if (pickupUv.x < dab.clip.x || pickupUv.y < dab.clip.y || pickupUv.x > dab.clip.z || pickupUv.y > dab.clip.w) {
    return;
  }

  const linear = p.flags.y > 0;
  const blendMode = p.flags.z;
  const strength = dab.toolA.w;
  const atlasIdx = d.u32(cell.x) * d.u32(65536) + pixelOffset;
  const base = std.unpack4x8unorm(atlasLayout.$.tileAtlas[atlasIdx]!);

  let result = d.vec4f(base);
  if (dab.toolC.w > 0) {
    result = fingerPaintCompositeInSpace(base, evaluated.color, evaluated.alpha * strength, blendMode, linear);
  } else {
    const bankSize = d.vec2f(dab.toolB.x, dab.toolB.y);
    const bankUv = std.div(
      std.clamp(std.mul(pickupUv, bankSize), d.vec2f(0.5), std.sub(bankSize, d.vec2f(0.5))),
      d.vec2f(std.textureDimensions(smudgeDepositLayout.$.bank))
    );
    const picked = sampleMixing(smudgeDepositLayout.$.bank, smudgeDepositLayout.$.sampler, bankUv, linear);
    result = retouchCompositeInSpace(base, picked, evaluated.alpha * strength, blendMode, linear);
  }

  if (p.flags.x > 0) {
    result = lockAlpha(base, result);
  }

  atlasLayout.$.tileAtlas[atlasIdx] = std.pack4x8unorm(result);
});

/** Entry points exposed so unit tests can resolve every compute kernel's WGSL without a GPU device. */
export const retouchComputeEntryPoints = {
  dryMixerDepositKernel,
  resampleWellKernel,
  mixerWellKernel,
  mixerDepositKernel,
  smudgeWellKernel,
  smudgeDepositKernel
};

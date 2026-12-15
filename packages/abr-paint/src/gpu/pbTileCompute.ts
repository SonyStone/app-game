import { colorPaintbrushAlpha, mixPaintbrushColorByte } from '@app-game/abr-brush/colorMaskAccumulation';
import {
  brushNoise,
  divideMaskBytes,
  grain,
  spacingCoverage,
  textureCoverage,
  textureTone
} from '@app-game/abr-brush/effects';
import { scalePaintbrushMaskByte } from '@app-game/abr-brush/maskAccumulation';
import { pencilCoverage } from '@app-game/abr-brush/pencil';
import { packAffineTip } from '@app-game/abr-brush/tipRasterGpu';
import {
  d,
  std,
  tgpu,
  type RenderFlag,
  type SampledFlag,
  type StorageFlag,
  type TgpuBindGroup,
  type TgpuRoot,
  type TgpuSampler,
  type TgpuTexture
} from 'typegpu';
import { TILE_SIZE, type Dab } from '../input';
import { flagsLane, originLane, stampLayout, textureLane, toneLane } from './abrShaders';
import type { commandBatch } from './commandBatch';

type TargetTexture = TgpuTexture<{ size: [number, number]; format: 'rgba8unorm' }> & SampledFlag & RenderFlag & StorageFlag;
type TipTexture = TgpuTexture & SampledFlag;
type StampGroup = TgpuBindGroup<typeof stampLayout.entries>;

/**
 * Single-pass tile-batched GPU compute rasterizer for Paintbrush (`PbTl`) primary masks (fixed-color and Color
 * Dynamics, affine sampled and computed tips) and Dual Brush affine secondary masks.
 *
 * Evaluates affine 16.16 fixed-point tips and Photoshop 8-bit accumulation directly in registers using a deterministic
 * spatial dither hash `(docX, docY, stampSeq, channel)`, eliminating CPU per-row scan conversion, intermediate scratch
 * buffers, multi-pass row-count prefix scans, and per-batch Texture<->Buffer copies.
 */
export function createPbTileCompute(root: TgpuRoot) {
  const device = root.device;
  const sharedReadTexture = root
    .createTexture({ size: [TILE_SIZE, TILE_SIZE], format: 'rgba8unorm' })
    .$usage('sampled');

  let primaryStampsCapacity = initialStampCapacity;
  let primaryStampsBuffer = root.createBuffer(d.arrayOf(PbPrimaryStamp, primaryStampsCapacity)).$usage('storage');
  let primaryUpload = new ArrayBuffer(primaryStampsCapacity * primaryStampBytes);
  let primaryFloats = new Float32Array(primaryUpload);
  let primaryInts = new Int32Array(primaryUpload);

  let secondaryStampsCapacity = initialStampCapacity;
  let secondaryStampsBuffer = root.createBuffer(d.arrayOf(PbSecondaryStamp, secondaryStampsCapacity)).$usage('storage');
  let secondaryUpload = new ArrayBuffer(secondaryStampsCapacity * secondaryStampBytes);
  let secondaryFloats = new Float32Array(secondaryUpload);
  let secondaryInts = new Int32Array(secondaryUpload);

  let tileIndicesCapacity = initialIndexCapacity;
  let tileIndicesBuffer = root.createBuffer(d.arrayOf(d.u32, tileIndicesCapacity)).$usage('storage');
  let tileIndicesScratch = new Uint32Array(initialIndexCapacity);

  const dispatchesBuffer = root.createBuffer(d.arrayOf(PbTileDispatch, maxDispatches)).$usage('storage');
  const dispatchScratch = new Int32Array(dispatchWords);

  const indexBuffers = Array.from({ length: maxDispatches }, (_, i) => root.createBuffer(d.u32, i).$usage('uniform'));
  const indexGroups = indexBuffers.map((buffer) => root.createBindGroup(pbIndexLayout, { index: buffer }));

  let primarySampledPipeline: ReturnType<typeof root.createComputePipeline> | undefined;
  let primaryComputedPipeline: ReturnType<typeof root.createComputePipeline> | undefined;
  let secondarySampledPipeline: ReturnType<typeof root.createComputePipeline> | undefined;

  let primaryTileGroups = new WeakMap<TargetTexture, ReturnType<typeof root.createBindGroup<typeof pbPrimaryTileLayout.entries>>>();
  let secondaryTileGroups = new WeakMap<TargetTexture, ReturnType<typeof root.createBindGroup<typeof pbSecondaryTileLayout.entries>>>();
  let secondaryTipGroups = new WeakMap<TipTexture, ReturnType<typeof root.createBindGroup<typeof pbSecondaryTipLayout.entries>>>();

  // Tracks the command batch that owns current dispatch/index cursors and stamp buffers.
  let activeBatch: ReturnType<typeof commandBatch> | undefined;
  let activeVersion = -1;
  let dispatchCursor = 0;
  let indexCursor = 0;
  let primaryStampBatch: ReturnType<typeof commandBatch> | undefined;
  let primaryStampVersion = -1;
  let primaryStampCursor = 0;
  let secondaryStampBatch: ReturnType<typeof commandBatch> | undefined;
  let secondaryStampVersion = -1;
  let secondaryStampCursor = 0;

  // Prepared shared batch from beginPaint so multi-tile stamps pack once per paint call.
  let preparedPrimary: PreparedPrimaryBatch | undefined;
  let preparedSecondary: PreparedSecondaryBatch | undefined;

  return {
    /** Compiles common sampled Paintbrush compute pipelines ahead of pen contact. */
    warm() {
      primarySampledPipeline ??= root.createComputePipeline({ compute: pbPrimarySampledKernel });
      secondarySampledPipeline ??= root.createComputePipeline({ compute: pbSecondarySampledKernel });
      root.unwrap(primarySampledPipeline);
      root.unwrap(secondarySampledPipeline);
    },
    /**
     * Packs and uploads all affine sampled primary dabs for a `beginPaint` call once across every touched tile.
     * Returns false when any primary dab requires the perspective fallback.
     */
    preparePrimarySampled(
      dabs: readonly Dab[],
      levelCount: number,
      dabSeqs: Pick<Map<Dab, number>, 'get'>
    ): boolean {
      const packed = packPrimarySampledBatch(dabs, levelCount, dabSeqs);
      preparedPrimary = packed;
      return !!packed;
    },
    /** Packs and uploads all computed primary dabs for a `beginPaint` call once across every touched tile. */
    preparePrimaryComputed(dabs: readonly Dab[], dabSeqs: Pick<Map<Dab, number>, 'get'>) {
      preparedPrimary = packPrimaryComputedBatch(dabs, dabSeqs);
    },
    /**
     * Packs and uploads all affine secondary dabs for a `beginPaint` call once across every touched tile.
     * Returns false when any secondary dab requires the perspective fallback.
     */
    prepareSecondarySampled(dabs: readonly Dab[], levelCount: number): boolean {
      const packed = packSecondarySampledBatch(dabs, levelCount);
      preparedSecondary = packed;
      return !!packed;
    },
    /** Drops shared beginPaint references after `endPaint`; GPU buffers remain valid until next upload flush. */
    clearPrepared() {
      preparedPrimary = undefined;
      preparedSecondary = undefined;
    },
    /**
     * Accumulates primary dabs for one tile in a single compute dispatch.
     * Returns false if any sampled tip is perspective-projected and needs the general row-planned fallback.
     */
    drawPrimary(
      paint: TargetTexture,
      stampGroup: StampGroup,
      commands: ReturnType<typeof commandBatch>,
      dabs: readonly Dab[],
      maskMode: 1 | 2,
      tx: number,
      ty: number,
      sampled: { levelCount: number } | undefined,
      dabSeqs: Pick<Map<Dab, number>, 'get'>,
      fallbackSeqStart: number
    ): boolean {
      if (!dabs.length) {
        return true;
      }

      let batch = preparedPrimary;
      const expectsSampled = !!sampled;
      if (!batch || batch.sampled !== expectsSampled || !dabs.every((dab) => batch!.indexByDab.has(dab))) {
        batch = sampled
          ? packPrimarySampledBatch(dabs, sampled.levelCount, dabSeqs, fallbackSeqStart)
          : packPrimaryComputedBatch(dabs, dabSeqs, fallbackSeqStart);
        if (!batch) {
          return false;
        }
      }

      const tileLeft = tx * TILE_SIZE;
      const tileTop = ty * TILE_SIZE;
      const tileRight = tileLeft + TILE_SIZE;
      const tileBottom = tileTop + TILE_SIZE;

      let count = 0;
      let minX = TILE_SIZE;
      let minY = TILE_SIZE;
      let maxX = 0;
      let maxY = 0;
      let batchMaxOpacity = 0;

      if (tileIndicesScratch.length < dabs.length) {
        tileIndicesScratch = new Uint32Array(nextPow2(dabs.length));
      }

      for (let i = 0; i < dabs.length; i++) {
        const dab = dabs[i]!;
        const localIdx = batch.indexByDab.get(dab)!;
        const left = Math.max(tileLeft, batch.rects[localIdx * 4]!);
        const top = Math.max(tileTop, batch.rects[localIdx * 4 + 1]!);
        const right = Math.min(tileRight, batch.rects[localIdx * 4 + 2]!);
        const bottom = Math.min(tileBottom, batch.rects[localIdx * 4 + 3]!);
        if (right <= left || bottom <= top) {
          continue;
        }

        tileIndicesScratch[count++] = batch.baseIndex + localIdx;
        minX = Math.min(minX, left - tileLeft);
        minY = Math.min(minY, top - tileTop);
        maxX = Math.max(maxX, right - tileLeft);
        maxY = Math.max(maxY, bottom - tileTop);
        batchMaxOpacity = Math.max(batchMaxOpacity, batch.opacities[localIdx]!);
      }

      if (count === 0) {
        return true;
      }

      ensureDispatchSpace(commands, count);
      const slot = dispatchCursor++;
      const firstIndex = indexCursor;
      indexCursor += count;

      device.queue.writeBuffer(root.unwrap(tileIndicesBuffer), firstIndex * 4, tileIndicesScratch, 0, count);
      dispatchScratch[0] = tx;
      dispatchScratch[1] = ty;
      dispatchScratch[2] = minX;
      dispatchScratch[3] = minY;
      dispatchScratch[4] = maxX;
      dispatchScratch[5] = maxY;
      dispatchScratch[6] = firstIndex;
      dispatchScratch[7] = count;
      dispatchScratch[8] = maskMode;
      dispatchScratch[9] = batchMaxOpacity;
      dispatchScratch[10] = 0;
      dispatchScratch[11] = 0;
      device.queue.writeBuffer(root.unwrap(dispatchesBuffer), slot * dispatchBytes, dispatchScratch);

      const width = maxX - minX;
      const height = maxY - minY;
      const encoder = commands.encoder();
      encoder.copyTextureToTexture(
        { texture: root.unwrap(paint), origin: [minX, minY] },
        { texture: root.unwrap(sharedReadTexture), origin: [minX, minY] },
        [width, height]
      );

      let tileGroup = primaryTileGroups.get(paint);
      if (!tileGroup) {
        tileGroup = root.createBindGroup(pbPrimaryTileLayout, {
          stamps: primaryStampsBuffer,
          tileIndices: tileIndicesBuffer,
          dispatches: dispatchesBuffer,
          paintRead: sharedReadTexture,
          paintWrite: paint
        });
        primaryTileGroups.set(paint, tileGroup);
      }

      if (sampled) {
        primarySampledPipeline ??= root.createComputePipeline({ compute: pbPrimarySampledKernel });
        primarySampledPipeline
          .with(stampGroup)
          .with(tileGroup)
          .with(indexGroups[slot]!)
          .with(encoder)
          .dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
      } else {
        primaryComputedPipeline ??= root.createComputePipeline({ compute: pbPrimaryComputedKernel });
        primaryComputedPipeline
          .with(stampGroup)
          .with(tileGroup)
          .with(indexGroups[slot]!)
          .with(encoder)
          .dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
      }

      primaryStampBatch = commands;
      primaryStampVersion = commands.version;
      return true;
    },
    /**
     * Accumulates affine secondary (dual-brush) dabs for one tile in a single compute dispatch.
     * Returns false if any secondary tip is perspective-projected and needs the general row-planned fallback.
     */
    drawSecondary(
      dualMask: TargetTexture,
      commands: ReturnType<typeof commandBatch>,
      dabs: readonly Dab[],
      tx: number,
      ty: number,
      tip: TipTexture,
      sampler: TgpuSampler,
      levelCount: number
    ): boolean {
      if (!dabs.length) {
        return true;
      }

      let batch = preparedSecondary;
      if (!batch || !dabs.every((dab) => batch!.indexByDab.has(dab))) {
        batch = packSecondarySampledBatch(dabs, levelCount);
        if (!batch) {
          return false;
        }
      }

      const tileLeft = tx * TILE_SIZE;
      const tileTop = ty * TILE_SIZE;
      const tileRight = tileLeft + TILE_SIZE;
      const tileBottom = tileTop + TILE_SIZE;

      let count = 0;
      let minX = TILE_SIZE;
      let minY = TILE_SIZE;
      let maxX = 0;
      let maxY = 0;

      if (tileIndicesScratch.length < dabs.length) {
        tileIndicesScratch = new Uint32Array(nextPow2(dabs.length));
      }

      for (let i = 0; i < dabs.length; i++) {
        const dab = dabs[i]!;
        const localIdx = batch.indexByDab.get(dab)!;
        const left = Math.max(tileLeft, batch.rects[localIdx * 4]!);
        const top = Math.max(tileTop, batch.rects[localIdx * 4 + 1]!);
        const right = Math.min(tileRight, batch.rects[localIdx * 4 + 2]!);
        const bottom = Math.min(tileBottom, batch.rects[localIdx * 4 + 3]!);
        if (right <= left || bottom <= top) {
          continue;
        }

        tileIndicesScratch[count++] = batch.baseIndex + localIdx;
        minX = Math.min(minX, left - tileLeft);
        minY = Math.min(minY, top - tileTop);
        maxX = Math.max(maxX, right - tileLeft);
        maxY = Math.max(maxY, bottom - tileTop);
      }

      if (count === 0) {
        return true;
      }

      ensureDispatchSpace(commands, count);
      const slot = dispatchCursor++;
      const firstIndex = indexCursor;
      indexCursor += count;

      device.queue.writeBuffer(root.unwrap(tileIndicesBuffer), firstIndex * 4, tileIndicesScratch, 0, count);
      dispatchScratch[0] = tx;
      dispatchScratch[1] = ty;
      dispatchScratch[2] = minX;
      dispatchScratch[3] = minY;
      dispatchScratch[4] = maxX;
      dispatchScratch[5] = maxY;
      dispatchScratch[6] = firstIndex;
      dispatchScratch[7] = count;
      dispatchScratch[8] = 0;
      dispatchScratch[9] = 255;
      dispatchScratch[10] = 0;
      dispatchScratch[11] = 0;
      device.queue.writeBuffer(root.unwrap(dispatchesBuffer), slot * dispatchBytes, dispatchScratch);

      const width = maxX - minX;
      const height = maxY - minY;
      const encoder = commands.encoder();
      encoder.copyTextureToTexture(
        { texture: root.unwrap(dualMask), origin: [minX, minY] },
        { texture: root.unwrap(sharedReadTexture), origin: [minX, minY] },
        [width, height]
      );

      let tileGroup = secondaryTileGroups.get(dualMask);
      if (!tileGroup) {
        tileGroup = root.createBindGroup(pbSecondaryTileLayout, {
          stamps: secondaryStampsBuffer,
          tileIndices: tileIndicesBuffer,
          dispatches: dispatchesBuffer,
          dualRead: sharedReadTexture,
          dualWrite: dualMask
        });
        secondaryTileGroups.set(dualMask, tileGroup);
      }

      let tipGroup = secondaryTipGroups.get(tip);
      if (!tipGroup) {
        tipGroup = root.createBindGroup(pbSecondaryTipLayout, { tip, sampler });
        secondaryTipGroups.set(tip, tipGroup);
      }

      secondarySampledPipeline ??= root.createComputePipeline({ compute: pbSecondarySampledKernel });
      secondarySampledPipeline
        .with(tipGroup)
        .with(tileGroup)
        .with(indexGroups[slot]!)
        .with(encoder)
        .dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));

      secondaryStampBatch = commands;
      secondaryStampVersion = commands.version;
      return true;
    },
    /** Owned GPU bytes for scratch textures, stamp slabs, and dispatch descriptors. */
    bytes() {
      return (
        TILE_SIZE * TILE_SIZE * 4 +
        primaryStampsCapacity * primaryStampBytes +
        secondaryStampsCapacity * secondaryStampBytes +
        tileIndicesCapacity * 4 +
        maxDispatches * dispatchBytes +
        maxDispatches * 4
      );
    },
    destroy() {
      sharedReadTexture.destroy();
      primaryStampsBuffer.destroy();
      secondaryStampsBuffer.destroy();
      tileIndicesBuffer.destroy();
      dispatchesBuffer.destroy();
      for (const buffer of indexBuffers) {
        buffer.destroy();
      }

      primaryTileGroups = new WeakMap();
      secondaryTileGroups = new WeakMap();
      secondaryTipGroups = new WeakMap();
      preparedPrimary = undefined;
      preparedSecondary = undefined;
    }
  };

  function flushPendingPrimaryStamps() {
    if (primaryStampBatch && primaryStampBatch.version === primaryStampVersion) {
      primaryStampBatch.flush();
    }

    primaryStampBatch = undefined;
    primaryStampVersion = -1;
    primaryStampCursor = 0;
  }

  function flushPendingSecondaryStamps() {
    if (secondaryStampBatch && secondaryStampBatch.version === secondaryStampVersion) {
      secondaryStampBatch.flush();
    }

    secondaryStampBatch = undefined;
    secondaryStampVersion = -1;
    secondaryStampCursor = 0;
  }

  function reservePrimaryRange(count: number) {
    ensurePrimaryCapacity(count);
    if (primaryStampBatch && primaryStampBatch.version === primaryStampVersion) {
      if (primaryStampCursor + count <= primaryStampsCapacity) {
        const start = primaryStampCursor;
        primaryStampCursor += count;
        return start;
      }

      flushPendingPrimaryStamps();
    }

    primaryStampCursor = count;
    return 0;
  }

  function reserveSecondaryRange(count: number) {
    ensureSecondaryCapacity(count);
    if (secondaryStampBatch && secondaryStampBatch.version === secondaryStampVersion) {
      if (secondaryStampCursor + count <= secondaryStampsCapacity) {
        const start = secondaryStampCursor;
        secondaryStampCursor += count;
        return start;
      }

      flushPendingSecondaryStamps();
    }

    secondaryStampCursor = count;
    return 0;
  }

  function ensurePrimaryCapacity(needed: number) {
    if (needed <= primaryStampsCapacity) {
      return;
    }

    flushPendingPrimaryStamps();
    primaryStampsBuffer.destroy();
    primaryStampsCapacity = nextPow2(needed);
    primaryStampsBuffer = root.createBuffer(d.arrayOf(PbPrimaryStamp, primaryStampsCapacity)).$usage('storage');
    primaryUpload = new ArrayBuffer(primaryStampsCapacity * primaryStampBytes);
    primaryFloats = new Float32Array(primaryUpload);
    primaryInts = new Int32Array(primaryUpload);
    primaryTileGroups = new WeakMap();
  }

  function ensureSecondaryCapacity(needed: number) {
    if (needed <= secondaryStampsCapacity) {
      return;
    }

    flushPendingSecondaryStamps();
    secondaryStampsBuffer.destroy();
    secondaryStampsCapacity = nextPow2(needed);
    secondaryStampsBuffer = root.createBuffer(d.arrayOf(PbSecondaryStamp, secondaryStampsCapacity)).$usage('storage');
    secondaryUpload = new ArrayBuffer(secondaryStampsCapacity * secondaryStampBytes);
    secondaryFloats = new Float32Array(secondaryUpload);
    secondaryInts = new Int32Array(secondaryUpload);
    secondaryTileGroups = new WeakMap();
  }

  function ensureDispatchSpace(commands: ReturnType<typeof commandBatch>, indexCount: number) {
    if (indexCount > tileIndicesCapacity) {
      commands.flush();
      flushPendingPrimaryStamps();
      flushPendingSecondaryStamps();
      tileIndicesBuffer.destroy();
      tileIndicesCapacity = nextPow2(indexCount);
      tileIndicesBuffer = root.createBuffer(d.arrayOf(d.u32, tileIndicesCapacity)).$usage('storage');
      primaryTileGroups = new WeakMap();
      secondaryTileGroups = new WeakMap();
      activeBatch = commands;
      activeVersion = commands.version;
      dispatchCursor = 0;
      indexCursor = 0;
      return;
    }

    if (commands !== activeBatch || commands.version !== activeVersion) {
      activeBatch = commands;
      activeVersion = commands.version;
      dispatchCursor = 0;
      indexCursor = 0;
      return;
    }

    if (dispatchCursor >= maxDispatches || indexCursor + indexCount > tileIndicesCapacity) {
      commands.flush();
      activeVersion = commands.version;
      dispatchCursor = 0;
      indexCursor = 0;
    }
  }

  function packPrimarySampledBatch(
    dabs: readonly Dab[],
    levelCount: number,
    dabSeqs: Pick<Map<Dab, number>, 'get'>,
    fallbackSeqStart = 0
  ): PreparedPrimaryBatch | undefined {
    const baseIndex = reservePrimaryRange(dabs.length);

    const rects = new Int32Array(dabs.length * 4);
    const opacities = new Uint8Array(dabs.length);
    const indexByDab = new Map<Dab, number>();

    for (let i = 0; i < dabs.length; i++) {
      const dab = dabs[i]!;
      const tip = dab.abr?.sampledTip;
      if (!tip || !dab.abr) {
        return undefined;
      }

      const packed = packAffineTip(tip, levelCount, false);
      if (!packed) {
        return undefined;
      }

      const level = packed.packedSampling & 15;
      const weight = (packed.packedSampling >> 4) & 511;
      const flags = (packed.packedSampling >> 14) & 15;
      const lod = Math.min(Math.max(0, levelCount - 1), level + weight / 256);
      const invStep = Math.pow(2, -lod);

      const data = dab.abr.data;
      const at = i * primaryStampWords;
      primaryInts[at] = packed.left;
      primaryInts[at + 1] = packed.top;
      primaryInts[at + 2] = packed.right;
      primaryInts[at + 3] = packed.bottom;
      primaryFloats[at + 4] = packed.u0;
      primaryFloats[at + 5] = packed.duDx;
      primaryFloats[at + 6] = packed.duDy;
      primaryFloats[at + 7] = lod;
      primaryFloats[at + 8] = packed.v0;
      primaryFloats[at + 9] = packed.dvDx;
      primaryFloats[at + 10] = packed.dvDy;
      primaryFloats[at + 11] = invStep;
      primaryFloats[at + 12] = packed.l0x;
      primaryFloats[at + 13] = packed.l0dx;
      primaryFloats[at + 14] = packed.l1x;
      primaryFloats[at + 15] = packed.l1dx;
      primaryFloats[at + 16] = packed.r0x;
      primaryFloats[at + 17] = packed.r0dx;
      primaryFloats[at + 18] = packed.r1x;
      primaryFloats[at + 19] = packed.r1dx;
      primaryInts[at + 20] = flags;
      primaryInts[at + 21] = packed.lSplit;
      primaryInts[at + 22] = packed.rSplit;
      primaryInts[at + 23] = packed.left - packed.originX;
      primaryFloats[at + 24] = data[8]!;
      primaryFloats[at + 25] = data[9]!;
      primaryFloats[at + 26] = data[10]!;
      primaryFloats[at + 27] = data[11]!;
      primaryFloats[at + 28] = data[12]!;
      primaryFloats[at + 29] = data[13]!;
      primaryFloats[at + 30] = data[14]!;
      primaryFloats[at + 31] = data[15]!;
      primaryInts[at + 32] = packed.originX;
      primaryInts[at + 33] = packed.originY;
      primaryInts[at + 34] = dabSeqs.get(dab) ?? fallbackSeqStart + i;

      const opacity = Math.fround(data[9]!);
      const opacityByte = Math.max(0, Math.min(255, Math.trunc(Math.fround(opacity * 255 + 0.5))));
      opacities[i] = opacityByte;

      rects[i * 4] = packed.left;
      rects[i * 4 + 1] = packed.top;
      rects[i * 4 + 2] = packed.right;
      rects[i * 4 + 3] = packed.bottom;
      indexByDab.set(dab, i);
    }

    // Back-propagate suffix max opacity so fixed-color pixels can break early once saturated.
    let suffixMax = 0;
    for (let i = dabs.length - 1; i >= 0; i--) {
      if (opacities[i]! > suffixMax) {
        suffixMax = opacities[i]!;
      }

      primaryInts[i * primaryStampWords + 35] = suffixMax;
    }

    device.queue.writeBuffer(
      root.unwrap(primaryStampsBuffer),
      baseIndex * primaryStampBytes,
      primaryUpload,
      0,
      dabs.length * primaryStampBytes
    );
    return { sampled: true, baseIndex, rects, opacities, indexByDab };
  }

  function packPrimaryComputedBatch(
    dabs: readonly Dab[],
    dabSeqs: Pick<Map<Dab, number>, 'get'>,
    fallbackSeqStart = 0
  ): PreparedPrimaryBatch {
    const baseIndex = reservePrimaryRange(dabs.length);

    const rects = new Int32Array(dabs.length * 4);
    const opacities = new Uint8Array(dabs.length);
    const indexByDab = new Map<Dab, number>();

    for (let i = 0; i < dabs.length; i++) {
      const dab = dabs[i]!;
      const data = dab.abr!.data;
      const rx = data[2]!;
      const ry = data[3]!;
      const cos = data[4]!;
      const sin = data[5]!;
      const ex = Math.abs(cos * rx) + Math.abs(sin * ry);
      const ey = Math.abs(sin * rx) + Math.abs(cos * ry);
      const left = Math.floor(dab.x - ex);
      const top = Math.floor(dab.y - ey);
      const right = Math.ceil(dab.x + ex);
      const bottom = Math.ceil(dab.y + ey);
      const originX = Math.floor(dab.x);
      const originY = Math.floor(dab.y);

      const at = i * primaryStampWords;
      primaryInts[at] = left;
      primaryInts[at + 1] = top;
      primaryInts[at + 2] = right;
      primaryInts[at + 3] = bottom;
      primaryFloats[at + 4] = dab.x - originX;
      primaryFloats[at + 5] = dab.y - originY;
      primaryFloats[at + 6] = rx;
      primaryFloats[at + 7] = ry;
      primaryFloats[at + 8] = cos;
      primaryFloats[at + 9] = sin;
      primaryFloats[at + 10] = data[6]!;
      primaryFloats[at + 11] = data[7]!;
      primaryFloats[at + 12] = 0;
      primaryFloats[at + 13] = 0;
      primaryFloats[at + 14] = 0;
      primaryFloats[at + 15] = 0;
      primaryFloats[at + 16] = 0;
      primaryFloats[at + 17] = 0;
      primaryFloats[at + 18] = 0;
      primaryFloats[at + 19] = 0;
      primaryInts[at + 20] = 0;
      primaryInts[at + 21] = 0;
      primaryInts[at + 22] = 0;
      primaryInts[at + 23] = 0;
      primaryFloats[at + 24] = data[8]!;
      primaryFloats[at + 25] = data[9]!;
      primaryFloats[at + 26] = data[10]!;
      primaryFloats[at + 27] = data[11]!;
      primaryFloats[at + 28] = data[12]!;
      primaryFloats[at + 29] = data[13]!;
      primaryFloats[at + 30] = data[14]!;
      primaryFloats[at + 31] = data[15]!;
      primaryInts[at + 32] = originX;
      primaryInts[at + 33] = originY;
      primaryInts[at + 34] = dabSeqs.get(dab) ?? fallbackSeqStart + i;

      const opacity = Math.fround(data[9]!);
      const opacityByte = Math.max(0, Math.min(255, Math.trunc(Math.fround(opacity * 255 + 0.5))));
      opacities[i] = opacityByte;

      rects[i * 4] = left;
      rects[i * 4 + 1] = top;
      rects[i * 4 + 2] = right;
      rects[i * 4 + 3] = bottom;
      indexByDab.set(dab, i);
    }

    let suffixMax = 0;
    for (let i = dabs.length - 1; i >= 0; i--) {
      if (opacities[i]! > suffixMax) {
        suffixMax = opacities[i]!;
      }

      primaryInts[i * primaryStampWords + 35] = suffixMax;
    }

    device.queue.writeBuffer(
      root.unwrap(primaryStampsBuffer),
      baseIndex * primaryStampBytes,
      primaryUpload,
      0,
      dabs.length * primaryStampBytes
    );
    return { sampled: false, baseIndex, rects, opacities, indexByDab };
  }

  function packSecondarySampledBatch(dabs: readonly Dab[], levelCount: number): PreparedSecondaryBatch | undefined {
    const baseIndex = reserveSecondaryRange(dabs.length);

    const rects = new Int32Array(dabs.length * 4);
    const indexByDab = new Map<Dab, number>();

    for (let i = 0; i < dabs.length; i++) {
      const dab = dabs[i]!;
      const tip = dab.abr?.sampledTip;
      if (!tip || !dab.abr) {
        return undefined;
      }

      const packed = packAffineTip(tip, levelCount, true);
      if (!packed) {
        return undefined;
      }

      const level = packed.packedSampling & 15;
      const weight = (packed.packedSampling >> 4) & 511;
      const flags = (packed.packedSampling >> 14) & 15;
      const lod = Math.min(Math.max(0, levelCount - 1), level + weight / 256);
      const invStep = Math.pow(2, -lod);

      const at = i * secondaryStampWords;
      secondaryInts[at] = packed.left;
      secondaryInts[at + 1] = packed.top;
      secondaryInts[at + 2] = packed.right;
      secondaryInts[at + 3] = packed.bottom;
      secondaryFloats[at + 4] = packed.u0;
      secondaryFloats[at + 5] = packed.duDx;
      secondaryFloats[at + 6] = packed.duDy;
      secondaryFloats[at + 7] = lod;
      secondaryFloats[at + 8] = packed.v0;
      secondaryFloats[at + 9] = packed.dvDx;
      secondaryFloats[at + 10] = packed.dvDy;
      secondaryFloats[at + 11] = invStep;
      secondaryFloats[at + 12] = packed.l0x;
      secondaryFloats[at + 13] = packed.l0dx;
      secondaryFloats[at + 14] = packed.l1x;
      secondaryFloats[at + 15] = packed.l1dx;
      secondaryFloats[at + 16] = packed.r0x;
      secondaryFloats[at + 17] = packed.r0dx;
      secondaryFloats[at + 18] = packed.r1x;
      secondaryFloats[at + 19] = packed.r1dx;
      secondaryInts[at + 20] = flags;
      secondaryInts[at + 21] = packed.lSplit;
      secondaryInts[at + 22] = packed.rSplit;
      secondaryInts[at + 23] = packed.left - packed.originX;
      secondaryInts[at + 24] = packed.originX;
      secondaryInts[at + 25] = packed.originY;
      secondaryInts[at + 26] = Math.round(dab.abr.data[15]! * 1024);
      secondaryInts[at + 27] = 0;

      rects[i * 4] = packed.left;
      rects[i * 4 + 1] = packed.top;
      rects[i * 4 + 2] = packed.right;
      rects[i * 4 + 3] = packed.bottom;
      indexByDab.set(dab, i);
    }

    device.queue.writeBuffer(
      root.unwrap(secondaryStampsBuffer),
      baseIndex * secondaryStampBytes,
      secondaryUpload,
      0,
      dabs.length * secondaryStampBytes
    );
    return { baseIndex, rects, indexByDab };
  }
}

type PreparedPrimaryBatch = {
  sampled: boolean;
  baseIndex: number;
  rects: Int32Array;
  opacities: Uint8Array;
  indexByDab: Map<Dab, number>;
};

type PreparedSecondaryBatch = {
  baseIndex: number;
  rects: Int32Array;
  indexByDab: Map<Dab, number>;
};

const initialStampCapacity = 4096;
const initialIndexCapacity = 65536;
const maxDispatches = 1024;

const PbPrimaryStamp = d.struct({
  rect: d.vec4i,
  geomA: d.vec4f,
  geomB: d.vec4f,
  edgeL: d.vec4f,
  edgeR: d.vec4f,
  sampling: d.vec4i,
  dynamics: d.vec4f,
  color: d.vec4f,
  info: d.vec4i
});

const PbSecondaryStamp = d.struct({
  rect: d.vec4i,
  geomA: d.vec4f,
  geomB: d.vec4f,
  edgeL: d.vec4f,
  edgeR: d.vec4f,
  sampling: d.vec4i,
  info: d.vec4i
});

const PbTileDispatch = d.struct({
  origin: d.vec4i,
  range: d.vec4i,
  mode: d.vec4i
});

const primaryStampBytes = d.sizeOf(PbPrimaryStamp);
const primaryStampWords = primaryStampBytes / 4;
const secondaryStampBytes = d.sizeOf(PbSecondaryStamp);
const secondaryStampWords = secondaryStampBytes / 4;
const dispatchBytes = d.sizeOf(PbTileDispatch);
const dispatchWords = dispatchBytes / 4;

const pbIndexLayout = tgpu.bindGroupLayout({
  index: { uniform: d.u32 }
});

const pbPrimaryTileLayout = tgpu.bindGroupLayout({
  stamps: { storage: d.arrayOf(PbPrimaryStamp), access: 'readonly' },
  tileIndices: { storage: d.arrayOf(d.u32), access: 'readonly' },
  dispatches: { storage: d.arrayOf(PbTileDispatch), access: 'readonly' },
  paintRead: { texture: d.texture2d() },
  paintWrite: { storageTexture: d.textureStorage2d('rgba8unorm', 'write-only') }
});

const pbSecondaryTipLayout = tgpu.bindGroupLayout({
  tip: { texture: d.texture2d() },
  sampler: { sampler: 'filtering' }
});

const pbSecondaryTileLayout = tgpu.bindGroupLayout({
  stamps: { storage: d.arrayOf(PbSecondaryStamp), access: 'readonly' },
  tileIndices: { storage: d.arrayOf(d.u32), access: 'readonly' },
  dispatches: { storage: d.arrayOf(PbTileDispatch), access: 'readonly' },
  dualRead: { texture: d.texture2d() },
  dualWrite: { storageTexture: d.textureStorage2d('rgba8unorm', 'write-only') }
});

/** Chris Wellons' lowbias32 finalizer for deterministic stateless per-pixel dither bytes. */
function mixDitherBits(value: number): number {
  'use gpu';
  let bits = d.u32(value);
  bits = bits ^ (bits >> 16);
  bits = bits * d.u32(0x7feb352d);
  bits = bits ^ (bits >> 15);
  bits = bits * d.u32(0x846ca68b);
  return bits ^ (bits >> 16);
}

/** Applies per-tip Noise, hoisted per-tip Texture tone, Pencil threshold, and adaptive spacing compensation. */
function applyPerTipEffects(
  rawCoverage: number,
  pxF: number,
  pyF: number,
  hasNoise: boolean,
  hasTexEachTip: boolean,
  hasPencil: boolean,
  patternTone: number,
  texMode: number,
  originX: number,
  originY: number,
  dynamics: d.v4f,
  spacingRatio: number
): number {
  'use gpu';
  let coverage = d.f32(rawCoverage);
  if (hasNoise) {
    const random = grain(pxF + originX, pyF + originY, dynamics.w);
    coverage = brushNoise(coverage, random);
  }

  if (hasTexEachTip) {
    coverage = textureCoverage(coverage, patternTone, texMode, dynamics.z);
  }

  if (hasPencil) {
    coverage = d.f32(pencilCoverage(coverage));
  }

  const spaced = spacingCoverage(coverage, dynamics.x, spacingRatio);
  return d.u32(std.round(std.clamp(spaced, d.f32(0), d.f32(1)) * 255));
}

/** Evaluates a computed tip's rotated quad and isotropic mip LOD using document-precision relative offsets. */
function sampleComputedTip(
  docX: number,
  docY: number,
  originX: number,
  originY: number,
  geomA: d.v4f,
  geomB: d.v4f,
  texSize: d.v2f
): number {
  'use gpu';
  const dx = d.f32(docX - originX) + 0.5 - geomA.x;
  const dy = d.f32(docY - originY) + 0.5 - geomA.y;
  const localX = dx * geomB.x + dy * geomB.y;
  const localY = -dx * geomB.y + dy * geomB.x;
  const halfX = std.max(0.00001, geomA.z);
  const halfY = std.max(0.00001, geomA.w);
  const cornerX = localX / halfX;
  const cornerY = localY / halfY;
  if (std.abs(cornerX) > 1 || std.abs(cornerY) > 1) {
    return d.f32(-1);
  }

  const tipUv = d.vec2f(cornerX * geomB.z * 0.5 + 0.5, cornerY * geomB.w * 0.5 + 0.5);
  const scaleX = texSize.x / (2 * halfX);
  const scaleY = texSize.y / (2 * halfY);
  const ddxSq = scaleX * scaleX * geomB.x * geomB.x + scaleY * scaleY * geomB.y * geomB.y;
  const ddySq = scaleX * scaleX * geomB.y * geomB.y + scaleY * scaleY * geomB.x * geomB.x;
  const lod = std.max(d.f32(0), 0.5 * std.log2(std.max(0.000001, std.max(ddxSq, ddySq))));
  return std.textureSampleLevel(stampLayout.$.tip, stampLayout.$.sampler, tipUv, lod).r;
}

/** Compile-time specialization slot so computed-tip pipelines prune tipPyramidLayout completely. */
const primarySampledSlot = tgpu.slot<boolean>(true);

/**
 * Single-pass tile accumulation helper specialized via {@link primarySampledSlot}
 * for either affine sampled tips or computed tips. Keeps paint state in registers across all stamps
 * with zero workgroup barriers so Apple Silicon and mobile GPUs run at full SIMD occupancy.
 */
const runPrimaryTileAccumulation = tgpu.fn([d.vec3u])((gid) => {
  'use gpu';
  const disp = pbPrimaryTileLayout.$.dispatches[pbIndexLayout.$.index]!;
  const lx = disp.origin.z + d.i32(gid.x);
  const ly = disp.origin.w + d.i32(gid.y);
  if (lx >= disp.range.x || ly >= disp.range.y) {
    return;
  }

  const coord = d.vec2i(lx, ly);
  const maskMode = disp.mode.x;
  const batchMaxOpacity = d.u32(disp.mode.y);
  const prevPixel = std.textureLoad(pbPrimaryTileLayout.$.paintRead, coord, 0);
  let prevA = d.u32(std.round(prevPixel.a * 255));
  if (maskMode === 1 && prevA >= batchMaxOpacity) {
    return;
  }

  const p = stampLayout.$.params;
  const hasNoise = p.flags[flagsLane.noise]! > 0;
  const hasTexEachTip = p.flags[flagsLane.texture]! > 0 && p.flags[flagsLane.textureEachTip]! > 0;
  const hasPencil = p.tone[toneLane.pencil]! > 0;
  const texMode = p.texture[textureLane.mode]!;
  const originX = p.origin[originLane.x]!;
  const originY = p.origin[originLane.y]!;

  let patternTone = d.f32(1);
  if (hasTexEachTip) {
    const sample = std.textureLoad(stampLayout.$.pattern, coord, 0).r;
    patternTone = textureTone(sample, p.tone[toneLane.invert]!, p.tone[toneLane.brightness]!, p.tone[toneLane.contrast]!);
  }

  const texSize = d.vec2f(std.textureDimensions(stampLayout.$.tip));
  const docX = disp.origin.x * 256 + lx;
  const docY = disp.origin.y * 256 + ly;
  const pixelHash = mixDitherBits(d.u32(docY) ^ mixDitherBits(d.u32(docX)));
  const pxF = d.f32(lx) + 0.5;
  const pyF = d.f32(ly) + 0.5;
  const firstIdx = d.u32(disp.range.z);
  const stampCount = d.u32(disp.range.w);

  let prevR = d.u32(0);
  let prevG = d.u32(0);
  let prevB = d.u32(0);
  if (maskMode !== 1) {
    prevR = d.u32(std.round(prevPixel.r * 255));
    prevG = d.u32(std.round(prevPixel.g * 255));
    prevB = d.u32(std.round(prevPixel.b * 255));
  }

  let fixedColor = d.vec3f(0);
  let changed = false;

  for (let k = d.u32(0); k < stampCount; k++) {
    const stampIdx = pbPrimaryTileLayout.$.tileIndices[firstIdx + k]!;
    if (maskMode === 1 && prevA >= d.u32(pbPrimaryTileLayout.$.stamps[stampIdx]!.info.w)) {
      break;
    }

    const rect = pbPrimaryTileLayout.$.stamps[stampIdx]!.rect;
    if (docX < rect.x || docX >= rect.z || docY < rect.y || docY >= rect.w) {
      continue;
    }

    const s = pbPrimaryTileLayout.$.stamps[stampIdx]!;
    const flow = s.dynamics.x;
    if (flow === 0) {
      continue;
    }

    const opacity = s.dynamics.y;
    const opacityByte = d.u32(std.clamp(std.fma(opacity, 255, 0.5), 0, 255));
    const partial = flow !== 1;
    const scaleSource = partial && opacity !== 1;
    const twoStageFlow = partial && !scaleSource;
    if (maskMode === 1 && !twoStageFlow && prevA >= opacityByte) {
      continue;
    }

    let rawCoverage = d.f32(0);
    if (primarySampledSlot.$) {
      const ix = docX - s.info.x;
      const iy = docY - s.info.y;
      const lxS = d.f32(ix);
      const lyS = d.f32(iy);
      const u = std.fma(s.geomA.y, lxS, std.fma(s.geomA.z, lyS, s.geomA.x));
      const v = std.fma(s.geomB.y, lxS, std.fma(s.geomB.z, lyS, s.geomB.x));
      const invStep = s.geomB.w;
      const uL = u * invStep;
      const vL = v * invStep;
      const wL = texSize.x * invStep;
      const hL = texSize.y * invStep;
      if (uL <= d.f32(-1) || uL >= wL || vL <= d.f32(-1) || vL >= hL) {
        continue;
      }

      if ((d.u32(s.sampling.x) & d.u32(4)) === d.u32(0)) {
        const useL1 = iy >= s.sampling.y;
        const lyL = d.f32(std.select(iy, iy - s.sampling.y, useL1));
        const xL = std.select(std.fma(s.edgeL.y, lyL, s.edgeL.x), std.fma(s.edgeL.w, lyL, s.edgeL.z), useL1);
        const useR1 = iy >= s.sampling.z;
        const lyR = d.f32(std.select(iy, iy - s.sampling.z, useR1));
        const xR = std.select(std.fma(s.edgeR.y, lyR, s.edgeR.x), std.fma(s.edgeR.w, lyR, s.edgeR.z), useR1);
        const spanStart = std.max(d.i32(0), d.i32(std.clamp(std.floor(std.min(xL, xR)), d.f32(-1000000), d.f32(1000000))));
        const spanEnd = d.i32(std.clamp(std.ceil(std.max(xL, xR)), d.f32(-1000000), d.f32(1000000)));
        if (ix < spanStart || ix >= spanEnd) {
          continue;
        }
      }

      const edgeU = std.clamp(uL + d.f32(1), d.f32(0), d.f32(1)) * std.clamp(wL - d.f32(0.00390625) - uL, d.f32(0), d.f32(1));
      const edgeV = std.clamp(vL + d.f32(1), d.f32(0), d.f32(1)) * std.clamp(hL - d.f32(0.00390625) - vL, d.f32(0), d.f32(1));
      const uv = d.vec2f((uL + d.f32(0.5)) / wL, (vL + d.f32(0.5)) / hL);
      const sampled = std.textureSampleLevel(stampLayout.$.tip, stampLayout.$.sampler, uv, s.geomA.w).r * edgeU * edgeV;
      if (sampled <= d.f32(0)) {
        continue;
      }

      rawCoverage = sampled;
    } else {
      const sampled = sampleComputedTip(docX, docY, s.info.x, s.info.y, s.geomA, s.geomB, texSize);
      if (sampled <= 0) {
        continue;
      }

      rawCoverage = sampled;
    }

    let value = applyPerTipEffects(
      rawCoverage,
      pxF,
      pyF,
      hasNoise,
      hasTexEachTip,
      hasPencil,
      patternTone,
      texMode,
      originX,
      originY,
      s.dynamics,
      s.color.w
    );
    if (value === 0) {
      continue;
    }

    const flowByte = d.u32(std.clamp(std.fma(flow, 255, 0.5), 0, 255));
    const d0 = mixDitherBits(d.u32(s.info.z) ^ pixelHash);

    if (maskMode === 1) {
      if (scaleSource) {
        value = scalePaintbrushMaskByte(value, flowByte, d0 & d.u32(255));
        if (value === 0) {
          continue;
        }
      }

      let result = d.u32(prevA);
      if (twoStageFlow) {
        const delta = scalePaintbrushMaskByte(value, 255 - prevA, (d0 >> d.u32(8)) & d.u32(255));
        result = prevA + scalePaintbrushMaskByte(delta, flowByte, (d0 >> d.u32(16)) & d.u32(255));
      } else if (prevA < opacityByte) {
        result = prevA + scalePaintbrushMaskByte(value, opacityByte - prevA, (d0 >> d.u32(8)) & d.u32(255));
      }

      if (result !== prevA) {
        prevA = result;
        fixedColor = d.vec3f(s.color.rgb);
        changed = true;
      }
    } else {
      if (partial) {
        value = scalePaintbrushMaskByte(value, flowByte, d0 & d.u32(255));
        if (value === 0) {
          continue;
        }
      }

      const noise = (d0 >> d.u32(8)) & d.u32(255);
      const fullOpacity = opacity === 1;
      const alpha = d.u32(colorPaintbrushAlpha(prevA, value, opacityByte, noise, fullOpacity));
      const numerator = std.select(scalePaintbrushMaskByte(value, opacityByte, noise), value, fullOpacity);
      const ratio = d.u32(divideMaskBytes(numerator, alpha));
      prevA = alpha;
      if (ratio !== 0) {
        const d1 = mixDitherBits(d0);
        const cr = d.u32(std.round(std.clamp(s.color.r, d.f32(0), d.f32(1)) * 255));
        const cg = d.u32(std.round(std.clamp(s.color.g, d.f32(0), d.f32(1)) * 255));
        const cb = d.u32(std.round(std.clamp(s.color.b, d.f32(0), d.f32(1)) * 255));
        prevR = d.u32(mixPaintbrushColorByte(prevR, cr, ratio, d1 & d.u32(255)));
        prevG = d.u32(mixPaintbrushColorByte(prevG, cg, ratio, (d1 >> d.u32(8)) & d.u32(255)));
        prevB = d.u32(mixPaintbrushColorByte(prevB, cb, ratio, (d1 >> d.u32(16)) & d.u32(255)));
      }

      changed = true;
    }
  }

  if (changed) {
    if (maskMode === 1) {
      const alpha = d.f32(prevA) / 255;
      std.textureStore(pbPrimaryTileLayout.$.paintWrite, coord, d.vec4f(std.mul(fixedColor, alpha), alpha));
    } else {
      std.textureStore(
        pbPrimaryTileLayout.$.paintWrite,
        coord,
        d.vec4f(d.f32(prevR) / 255, d.f32(prevG) / 255, d.f32(prevB) / 255, d.f32(prevA) / 255)
      );
    }
  }
});

const runPrimarySampled = runPrimaryTileAccumulation.with(primarySampledSlot, true);
const runPrimaryComputed = runPrimaryTileAccumulation.with(primarySampledSlot, false);

const pbPrimarySampledKernel = tgpu.computeFn({
  workgroupSize: [8, 8],
  in: { gid: d.builtin.globalInvocationId }
})(({ gid }) => {
  'use gpu';
  runPrimarySampled(gid);
});

const pbPrimaryComputedKernel = tgpu.computeFn({
  workgroupSize: [8, 8],
  in: { gid: d.builtin.globalInvocationId }
})(({ gid }) => {
  'use gpu';
  runPrimaryComputed(gid);
});

/** Single-pass Dual Brush secondary mask kernel with exact byte source-over and saturation early-out. */
const pbSecondarySampledKernel = tgpu.computeFn({
  workgroupSize: [8, 8],
  in: { gid: d.builtin.globalInvocationId }
})(({ gid }) => {
  'use gpu';
  const disp = pbSecondaryTileLayout.$.dispatches[pbIndexLayout.$.index]!;
  const lx = disp.origin.z + d.i32(gid.x);
  const ly = disp.origin.w + d.i32(gid.y);
  if (lx >= disp.range.x || ly >= disp.range.y) {
    return;
  }

  const coord = d.vec2i(lx, ly);
  let dst = d.u32(std.round(std.textureLoad(pbSecondaryTileLayout.$.dualRead, coord, 0).a * 255));
  if (dst >= d.u32(255)) {
    return;
  }

  const texSize = d.vec2f(std.textureDimensions(pbSecondaryTipLayout.$.tip));
  const docX = disp.origin.x * 256 + lx;
  const docY = disp.origin.y * 256 + ly;
  const firstIdx = d.u32(disp.range.z);
  const stampCount = d.u32(disp.range.w);
  let changed = false;

  for (let k = d.u32(0); k < stampCount; k++) {
    const stampIdx = pbSecondaryTileLayout.$.tileIndices[firstIdx + k]!;
    const rect = pbSecondaryTileLayout.$.stamps[stampIdx]!.rect;
    if (docX < rect.x || docX >= rect.z || docY < rect.y || docY >= rect.w) {
      continue;
    }

    const s = pbSecondaryTileLayout.$.stamps[stampIdx]!;
    const ix = docX - s.info.x;
    const iy = docY - s.info.y;
    const lxS = d.f32(ix);
    const lyS = d.f32(iy);
    const u = std.fma(s.geomA.y, lxS, std.fma(s.geomA.z, lyS, s.geomA.x));
    const v = std.fma(s.geomB.y, lxS, std.fma(s.geomB.z, lyS, s.geomB.x));
    const invStep = s.geomB.w;
    const uL = u * invStep;
    const vL = v * invStep;
    const wL = texSize.x * invStep;
    const hL = texSize.y * invStep;
    if (uL <= d.f32(-1) || uL >= wL || vL <= d.f32(-1) || vL >= hL) {
      continue;
    }

    if ((d.u32(s.sampling.x) & d.u32(4)) === d.u32(0)) {
      const useL1 = iy >= s.sampling.y;
      const lyL = d.f32(std.select(iy, iy - s.sampling.y, useL1));
      const xL = std.select(std.fma(s.edgeL.y, lyL, s.edgeL.x), std.fma(s.edgeL.w, lyL, s.edgeL.z), useL1);
      const useR1 = iy >= s.sampling.z;
      const lyR = d.f32(std.select(iy, iy - s.sampling.z, useR1));
      const xR = std.select(std.fma(s.edgeR.y, lyR, s.edgeR.x), std.fma(s.edgeR.w, lyR, s.edgeR.z), useR1);
      const spanStart = std.max(d.i32(0), d.i32(std.clamp(std.floor(std.min(xL, xR)), d.f32(-1000000), d.f32(1000000))));
      const spanEnd = d.i32(std.clamp(std.ceil(std.max(xL, xR)), d.f32(-1000000), d.f32(1000000)));
      if (ix < spanStart || ix > spanEnd) {
        continue;
      }
    }

    const edgeU = std.clamp(uL + d.f32(1), d.f32(0), d.f32(1)) * std.clamp(wL - d.f32(0.00390625) - uL, d.f32(0), d.f32(1));
    const edgeV = std.clamp(vL + d.f32(1), d.f32(0), d.f32(1)) * std.clamp(hL - d.f32(0.00390625) - vL, d.f32(0), d.f32(1));
    const uv = d.vec2f((uL + d.f32(0.5)) / wL, (vL + d.f32(0.5)) / hL);
    let cov = std.textureSampleLevel(pbSecondaryTipLayout.$.tip, pbSecondaryTipLayout.$.sampler, uv, s.geomA.w).r * edgeU * edgeV;
    if (cov <= d.f32(0)) {
      continue;
    }

    if (s.info.z > 1024) {
      cov = spacingCoverage(cov, d.f32(1), d.f32(s.info.z) / 1024);
    }

    const src = d.u32(std.round(std.clamp(cov, d.f32(0), d.f32(1)) * 255));
    if (src === 0) {
      continue;
    }

    const product = src * (255 - dst) + 128;
    const next = dst + ((product + (product >> 8)) >> 8);
    if (next !== dst) {
      dst = next;
      changed = true;
      if (dst >= d.u32(255)) {
        break;
      }
    }
  }

  if (changed) {
    const alpha = d.f32(dst) / 255;
    std.textureStore(pbSecondaryTileLayout.$.dualWrite, coord, d.vec4f(alpha, alpha, alpha, alpha));
  }
});

function nextPow2(value: number) {
  return 2 ** Math.ceil(Math.log2(Math.max(1, value)));
}

/** Entry points exposed so unit tests can resolve every compute kernel's WGSL without a GPU device. */
export const pbTileComputeEntryPoints = {
  pbPrimarySampledKernel,
  pbPrimaryComputedKernel,
  pbSecondarySampledKernel
};

import { projectionBlockWords as block } from './tipProjectionBlocks';
import { d, std, tgpu, type TgpuRoot } from 'typegpu';
import type { createTipRasterPlan } from './tipRasterPlan';
import { writeSampledTip, type sampledTipTransform } from './sampledTipRaster';
import type { TipRasterSpan } from './tipRasterWriter';
import { tipSamplingLevel, type TipLevel } from './tipSampling';

/** Uploads the verified tip pyramid once, preserving its byte-valued levels.
 * Prepared batches own immutable command buffers, so recording later batches
 * cannot overwrite commands awaiting submission. Released batches reuse a bounded
 * pool of at most 16 uploads / 4 MiB of GPU storage plus equally sized CPU arrays.
 * Supply levels from createTipPyramid.
 * Submit recorded commands before destroying their batches or this owner.
 * No CPU pixel rasterization or GPU readback.
 */
export function createTipRasterGpu(root: TgpuRoot, levels: readonly TipLevel[]) {
  const descriptors: d.v4u[] = [];
  const byteCount = levels.reduce((sum, level) => sum + level.width * level.height, 0);
  const packed = new Uint32Array(Math.max(1, Math.ceil(byteCount / 4)));
  const packedBytes = littleEndian ? new Uint8Array(packed.buffer) : undefined;
  let offset = 0;
  for (const level of levels) {
    const count = level.width * level.height;
    descriptors.push(d.vec4u(level.width, level.height, offset, 0));
    if (packedBytes && level.data instanceof Uint8Array) {
      packedBytes.set(level.data.subarray(0, count), offset);
      offset += count;
    } else {
      for (let i = 0; i < count; i++, offset++) {
        packed[offset >> 2]! |= level.data[i]! << ((offset & 3) * 8);
      }
    }
  }

  const pixels = root.createBuffer(d.arrayOf(d.u32, packed.length), packed).$usage('storage');
  const sizes = root.createBuffer(d.arrayOf(d.vec4u, descriptors.length), descriptors).$usage('storage');
  const pyramidGroup = root.createBindGroup(tipPyramidLayout, { pixels, sizes });
  const available: ReturnType<typeof makeUpload>[] = [];
  let availableBytes = 0;
  let disposed = false;
  return {
    /** Static read-only pyramid bindings for direct GPU affine tip sampling without row plans. */
    pyramidGroup,
    /** Number of uploaded pyramid levels. */
    levelCount: levels.length,
    /** Packs small affine tips directly into reusable row buffers. Returns undefined for
     * overlapping/split row writes or perspective tips, which require the general planner.
     * Exterior bytes are zero coverage; this path is for mask consumers only.
     * secondary selects the affine secondary scan and sampling policy, including its extra axis column.
     */
    prepareAffine(tips: readonly ReturnType<typeof sampledTipTransform>[], secondary = false) {
      if (disposed) throw new Error('The tip rasterizer is disposed.');
      if (tips.some(tip => tip.quad.some(vertex => vertex[4] !== undefined))) return undefined;
      const origins = tips.map(tip => ({ x: Math.floor(tip.bounds.left / 4) * 4, y: tip.bounds.top }));
      const rowCount = tips.reduce((sum, tip) => sum + tip.bounds.bottom - tip.bounds.top, 0);
      const upload = borrowUpload(rowCount, rowCount, tips.length, 1);
      const { rowWords, spanWords, destinationWords } = upload;
      rowWords.fill(0, 0, rowCount * rowWordStride);
      let baseRow = 0, length = 0, supported = true;
      const firstRows: number[] = [];
      for (let index = 0; index < tips.length; index++) {
        const tip = tips[index]!, origin = origins[index]!;
        const width = tip.bounds.right - origin.x + Number(secondary && tip.axisAligned), height = tip.bounds.bottom - origin.y;
        const stride = Math.ceil((width + 4) / 4) * 4;
        firstRows.push(baseRow);
        const at = index * destinationWordStride;
        destinationWords[at] = width; destinationWords[at + 1] = height;
        destinationWords[at + 2] = baseRow; destinationWords[at + 3] = length;
        length += width * height;
        const write = (offset: number, count: number, source?: TipRasterSpan) => {
          let consumed = 0;
          while (consumed < count) {
            const row = Math.floor((offset + consumed) / stride), start = (offset + consumed) % stride;
            const size = Math.min(count - consumed, stride - start), end = start + size;
            if (row >= 0 && row < height && size > 0) {
              const rowAt = (baseRow + row) * rowWordStride;
              const spanAt = (baseRow + row) * tipSpanWords;
              const o = tipSpanOffsets;
              if (source) {
                // A convex affine tip normally emits one source span per row. Keep
                // the general planner for any future writer that violates that contract.
                if (rowWords[rowAt + 1] || source.options?.perspective) { supported = false; return; }
                rowWords[rowAt] = baseRow + row; rowWords[rowAt + 1] = 1;
                packAffineSpan(spanWords, spanAt, start, size, source, consumed);
              } else if (rowWords[rowAt + 1]) {
                const oldStart = spanWords[spanAt + o.start]!, oldEnd = oldStart + spanWords[spanAt + o.count]!;
                if (start <= oldStart && end >= oldEnd) rowWords[rowAt + 1] = 0;
                else if (start <= oldStart && end > oldStart) {
                  const advance = end - oldStart;
                  spanWords[spanAt + o.start] = end;
                  spanWords[spanAt + o.count] = oldEnd - end;
                  spanWords[spanAt + o.x] = spanWords[spanAt + o.x]! + spanWords[spanAt + o.dx]! * advance;
                  spanWords[spanAt + o.y] = spanWords[spanAt + o.y]! + spanWords[spanAt + o.dy]! * advance;
                } else if (start > oldStart && start < oldEnd) {
                  if (end < oldEnd) { supported = false; return; }
                  spanWords[spanAt + o.count] = start - oldStart;
                }
              }
            }
            consumed += size;
          }
        };
        // Each tip starts in distinct, zeroed rows. Initial clears cannot remove
        // anything until the writer has emitted its first source span.
        let hasSource = false;
        writeSampledTip(levels, tip, { byteOffset: 0, clear: (start, end) => {
          if (hasSource) write(start, end - start);
        }, span: source => { hasSource = true; write(source.offset, source.count, source); } },
          { offset: 0, stride, width, height, originX: origin.x, originY: origin.y, secondary });
        baseRow += height;
        if (!supported) { recycleUpload(upload); return undefined; }
      }
      const queue = root.device.queue;
      if (rowCount) {
        queue.writeBuffer(root.unwrap(upload.rows), 0, rowWords.buffer, 0, rowCount * rowWordStride * 4);
        queue.writeBuffer(root.unwrap(upload.spans), 0, spanWords.buffer, 0, rowCount * tipSpanWords * 4);
      }
      if (tips.length) queue.writeBuffer(root.unwrap(upload.destinations), 0, destinationWords.buffer, 0, tips.length * destinationWordStride * 4);
      return { ...borrowedBatch(upload, firstRows, length), origins };
    },
    /** Compiles a batch of row plans into GPU buffers, with no shared mutable upload slots. */
    prepare(plans: readonly ReturnType<typeof createTipRasterPlan>[]) {
      if (disposed) throw new Error('The tip rasterizer is disposed.');
      const projection = collectProjectionBlocks(plans);
      const rowCount = plans.reduce((sum, plan) => sum + plan.rows.length, 0);
      let spanCount = 0;
      for (const plan of plans) {
        const first = plan.rowRange?.[0] ?? 0, end = plan.rowRange?.[1] ?? plan.rows.length;
        for (let row = first; row < end; row++) spanCount += plan.rows[row]!.length;
      }
      const upload = borrowUpload(rowCount, spanCount, plans.length, projection.length);
      const { rowWords, spanWords, destinationWords, blockWords } = upload;
      rowWords.fill(0);
      blockWords.fill(0);
      let spanIndex = 0;
      const firstRows: number[] = [];
      let rowIndex = 0, destinationIndex = 0;
      let length = 0;
      for (const plan of plans) {
        firstRows.push(rowIndex);
        const at = destinationIndex++ * destinationWordStride;
        destinationWords[at] = plan.width;
        destinationWords[at + 1] = plan.height;
        destinationWords[at + 2] = rowIndex;
        destinationWords[at + 3] = length;
        length += plan.width * plan.height;
        const first = plan.rowRange?.[0] ?? 0, end = plan.rowRange?.[1] ?? plan.rows.length;
        // Untouched rows already contain zero counts in the typed upload. Their offsets are immaterial.
        const baseRow = rowIndex;
        rowIndex += plan.rows.length;
        for (let index = first; index < end; index++) {
          const row = plan.rows[index]!;
          const rowAt = (baseRow + index) * rowWordStride;
          rowWords[rowAt] = spanIndex;
          rowWords[rowAt + 1] = row.length;
          for (const segment of row) {
            const source = segment.source;
            const sampling = source?.sampling;
            const perspective = source?.options?.perspective;
            const boundary = 65536 >> (sampling?.level ?? 0);
            const weight = sampling?.blend ? Math.max(0, Math.min(255, Math.trunc(
              (boundary - sampling.fixed) * (255 / (boundary - (boundary >> 1))) + 0.5))) + 1 : 0;
            const projectionRange = perspective ? projection.ranges.get(perspective.data)! : undefined;
            const at = spanIndex++ * tipSpanWords;
            spanWords[at + tipSpanOffsets.start] = segment.start;
            spanWords[at + tipSpanOffsets.count] = segment.count;
            spanWords[at + tipSpanOffsets.x] = perspective
              ? projectionRange!.base + ((perspective.offset >>> 3) - projectionRange!.first) * block.stride
              : source?.x ?? 0;
            spanWords[at + tipSpanOffsets.y] = perspective ? perspective.offset & 7 : source?.y ?? 0;
            spanWords[at + tipSpanOffsets.dx] = source?.dx ?? 0;
            spanWords[at + tipSpanOffsets.dy] = source?.dy ?? 0;
            spanWords[at + tipSpanOffsets.level] = sampling?.level ?? 0;
            spanWords[at + tipSpanOffsets.weight] = weight;
            spanWords[at + tipSpanOffsets.bias] = source?.options?.fractionBias ?? 1;
            spanWords[at + tipSpanOffsets.mode] = perspective ? 2 : Number(!!source && !!sampling &&
              source.options?.allowCopy !== false && !sampling.blend && sampling.level === 0 &&
              source.dx === 65536 && source.dy === 0 && ((source.x | source.y) & 65280) === 0);
            spanWords[at + tipSpanOffsets.clear] = Number(!source);
            spanWords[at + tipSpanOffsets.generalAffine] = Number(source?.options?.rowSpecialization === false);
          }
        }
      }
      for (const [data, range] of projection.ranges)
        blockWords.set(data.subarray(range.first * block.stride, range.end * block.stride), range.base);
      projection.ranges.clear();
      upload.blocks.write(blockWords.buffer);
      upload.rows.write(rowWords.buffer);
      upload.spans.write(spanWords.buffer);
      upload.destinations.write(destinationWords.buffer);
      return borrowedBatch(upload, firstRows, length);
    },
    /** Retained upload storage; borrowed active batches report their own bytes. */
    get pooledBytes() { return availableBytes; },
    destroy() {
      disposed = true;
      for (const upload of available) upload.destroy();
      available.length = 0;
      availableBytes = 0;
      pixels.destroy(); sizes.destroy();
    }
  };

  function borrowUpload(rowCount: number, spanCount: number, planCount: number, blockCount: number) {
    const index = available.findIndex(slot => slot.rowCount >= rowCount && slot.spanCount >= spanCount &&
      slot.planCount >= planCount && slot.blockCount >= blockCount);
    if (index < 0) return makeUpload(rowCount, spanCount, planCount, blockCount);
    const upload = available.splice(index, 1)[0]!;
    availableBytes -= upload.bytes;
    return upload;
  }

  function recycleUpload(upload: ReturnType<typeof makeUpload>) {
    if (!disposed && available.length < 16 && availableBytes + upload.bytes <= 4 * 1024 * 1024) {
      available.push(upload);
      availableBytes += upload.bytes;
    } else upload.destroy();
  }

  function borrowedBatch(upload: ReturnType<typeof makeUpload>, firstRows: number[], length: number) {
    let released = false;
    return {
      group: upload.group,
      destinations: upload.destinations,
      /** First uploaded row for each input plan, including mixed-height plans. */
      firstRows,
      length,
      /** Bytes borrowed until release or destroy. */
      bytes: upload.bytes,
      /** Submit all readers before releasing this batch back to its owner. */
      release() { if (!released) { released = true; recycleUpload(upload); } },
      destroy() { if (!released) { released = true; upload.destroy(); } }
    };
  }

  /** Power-of-two capacities amortize immutable batch uploads without growing with stroke length. */
  function makeUpload(rowCount: number, spanCount: number, planCount: number, blockCount: number) {
    const capacity = (size: number) => 2 ** Math.ceil(Math.log2(Math.max(1, size)));
    rowCount = capacity(rowCount); spanCount = capacity(spanCount);
    planCount = capacity(planCount); blockCount = capacity(blockCount);
    const rowWords = new Uint32Array(rowCount * rowWordStride);
    const spanWords = new Uint32Array(spanCount * tipSpanWords);
    const destinationWords = new Uint32Array(planCount * destinationWordStride);
    const blockWords = new Int32Array(blockCount);
    const rows = root.createBuffer(d.arrayOf(d.vec2u, rowCount)).$usage('storage');
    const spans = root.createBuffer(d.arrayOf(TipSpan, spanCount)).$usage('storage');
    const destinations = root.createBuffer(d.arrayOf(d.vec4u, planCount)).$usage('storage');
    const blocks = root.createBuffer(d.arrayOf(d.i32, blockCount)).$usage('storage');
    return { rowCount, spanCount, planCount, blockCount, rowWords, spanWords, destinationWords, blockWords,
      rows, spans, destinations, blocks,
      group: root.createBindGroup(tipRasterLayout, { pixels, sizes, rows, spans, blocks }),
      bytes: rowWords.byteLength + spanWords.byteLength + destinationWords.byteLength + blockWords.byteLength,
      destroy() { rows.destroy(); spans.destroy(); destinations.destroy(); blocks.destroy(); }
    };
  }
}

/** Integer parameters for a final, nonoverlapping row interval.
 * Mode 0 is affine filtering, 1 is a direct copy, 2 is perspective filtering.
 * Perspective mode uses x as its first block word and y as its pixel phase.
 */
const TipSpan = d.struct({
  start: d.u32, count: d.u32, x: d.i32, y: d.i32, dx: d.i32, dy: d.i32,
  level: d.u32, weight: d.i32, bias: d.i32, mode: d.u32, clear: d.u32, generalAffine: d.u32
});

const rowWordStride = d.sizeOf(d.vec2u) / Uint32Array.BYTES_PER_ELEMENT;
const destinationWordStride = d.sizeOf(d.vec4u) / Uint32Array.BYTES_PER_ELEMENT;
const tipSpanWords = d.sizeOf(TipSpan) / Uint32Array.BYTES_PER_ELEMENT;
const tipSpanOffsets = Object.fromEntries(Object.keys(TipSpan.propTypes).map(key => [key,
  d.memoryLayoutOf(TipSpan, span => span[key as keyof d.InferInput<typeof TipSpan>]).offset / Uint32Array.BYTES_PER_ELEMENT
])) as Record<keyof d.InferInput<typeof TipSpan>, number>;

/** Read-only source and row commands, usable from compute or fragment shaders. */
export const tipRasterLayout = tgpu.bindGroupLayout({
  pixels: { storage: d.arrayOf(d.u32), access: 'readonly' },
  sizes: { storage: d.arrayOf(d.vec4u), access: 'readonly' },
  rows: { storage: d.arrayOf(d.vec2u), access: 'readonly' },
  spans: { storage: d.arrayOf(TipSpan), access: 'readonly' },
  blocks: { storage: d.arrayOf(d.i32), access: 'readonly' }
});

/** Returns a byte, or -1 when the format's polygon writer leaves this pixel untouched.
 * row is the batch-global row index; x is viewport-local. Uses no float filtering.
 */
export const sampleTipPlanByte = tgpu.fn([d.u32, d.u32], d.i32)((x, row) => {
  'use gpu';
  const range = tipRasterLayout.$.rows[row]!;
  // Find the disjoint interval without sampling unrelated clear/source ranges.
  let first = range.x;
  let end = range.x + range.y;
  while (first < end) {
    const middle = first + ((end - first) >> 1);
    const s = tipRasterLayout.$.spans[middle]!;
    if (x < s.start) { end = middle; continue; }
    if (x >= s.start + s.count) { first = middle + 1; continue; }
    if (s.clear !== 0) return d.i32(0);
    // Explicit unsigned arithmetic preserves the original signed 32-bit wrapping.
    const step = x - s.start;
    if (s.mode === 2) {
      const pixel = d.u32(s.y) + step;
      const phase = pixel & 7;
      const at = d.u32(s.x) + (pixel >> 3) * block.stride;
      const px = signedBits(unsignedBits(tipRasterLayout.$.blocks[at + block.x]!) + phase * unsignedBits(tipRasterLayout.$.blocks[at + block.dx]!));
      const py = signedBits(unsignedBits(tipRasterLayout.$.blocks[at + block.y]!) + phase * unsignedBits(tipRasterLayout.$.blocks[at + block.dy]!));
      const lod = unsignedBits(tipRasterLayout.$.blocks[at + block.level]!) + phase * unsignedBits(tipRasterLayout.$.blocks[at + block.levelStep]!);
      const level = lod >> 8;
      const fraction = d.i32(lod & 255);
      let value = tipLevel(level, px, py, 1);
      if (fraction !== 0) {
        const coarse = tipLevel(level + 1, px, py, 1);
        value += ((coarse - value) * (fraction + 1)) >> 8;
      }
      return value;
    }
    const px = signedBits(unsignedBits(s.x) + step * unsignedBits(s.dx));
    const py = signedBits(unsignedBits(s.y) + step * unsignedBits(s.dy));
    if (s.mode === 1) return tipPixel(s.level, px >> 16, py >> 16);
    let value = tipLevel(s.level, px, py, s.bias);
    if (s.weight !== 0) {
      const fineRow = py >> (s.level + 16);
      if (s.generalAffine === 0 && s.dy === 0 && (fineRow < -1 || fineRow >= d.i32(tipRasterLayout.$.sizes[s.level]!.y))) return d.i32(0);
      const coarse = tipLevel(s.level + 1, px, py, 1);
      value += ((coarse - value) * s.weight) >> 8;
    }
    return value;
  }
  return d.i32(-1);
});

/** Optional standalone batch destination. Each record is width, height, first row, output offset. */
export const tipRasterOutputLayout = tgpu.bindGroupLayout({
  destinations: { storage: d.arrayOf(d.vec4u), access: 'readonly' },
  output: { storage: d.arrayOf(d.u32), access: 'mutable' }
});

/** Dispatch ceil(maxWidth/8), ceil(maxHeight/8), planCount; preserves unwritten pixels. */
export const tipRasterKernel = tgpu.computeFn({ workgroupSize: [8, 8], in: { id: d.builtin.globalInvocationId } })(({ id }) => {
  'use gpu';
  const target = tipRasterOutputLayout.$.destinations[id.z]!;
  if (id.x >= target.x || id.y >= target.y) return;
  const value = sampleTipPlanByte(id.x, target.z + id.y);
  if (value >= 0) tipRasterOutputLayout.$.output[target.w + id.y * target.x + id.x] = d.u32(value);
});

const tipLevel = tgpu.fn([d.u32, d.i32, d.i32, d.i32], d.i32)((level, x, y, bias) => {
  'use gpu';
  const size = tipRasterLayout.$.sizes[level]!;
  const ix = x >> (level + 16);
  const iy = y >> (level + 16);
  if (ix < -1 || iy < -1 || ix >= d.i32(size.x) || iy >= d.i32(size.y)) return d.i32(0);
  const fx = ((x >> (level + 8)) & 255) + bias;
  const fy = ((y >> (level + 8)) & 255) + bias;
  const a = tipPixel(level, ix, iy);
  const b = tipPixel(level, ix + 1, iy);
  const c = tipPixel(level, ix, iy + 1);
  const e = tipPixel(level, ix + 1, iy + 1);
  const top = a + (((b - a) * fx) >> 8);
  const bottom = c + (((e - c) * fx) >> 8);
  return top + (((bottom - top) * fy) >> 8);
});

const tipPixel = tgpu.fn([d.u32, d.i32, d.i32], d.i32)((level, x, y) => {
  'use gpu';
  const size = tipRasterLayout.$.sizes[level]!;
  if (x < 0 || y < 0 || x >= d.i32(size.x) || y >= d.i32(size.y)) return d.i32(0);
  const offset = size.z + d.u32(y) * size.x + d.u32(x);
  return d.i32((tipRasterLayout.$.pixels[offset >> 2]! >> ((offset & 3) * 8)) & 255);
});

// Keep the coordinate wrapping explicit at the signed/unsigned boundary.
const unsignedBits = tgpu.fn([d.i32], d.u32)`(value: i32) -> u32 { return bitcast<u32>(value); }`;
const signedBits = tgpu.fn([d.u32], d.i32)`(value: u32) -> i32 { return bitcast<i32>(value); }`;

/** Assigns upload offsets to referenced ranges, shared by all crops of a row. */
function collectProjectionBlocks(plans: readonly ReturnType<typeof createTipRasterPlan>[]) {
  const ranges = new Map<Int32Array, { first: number; end: number; base: number }>();
  for (const plan of plans) {
    const firstRow = plan.rowRange?.[0] ?? 0, endRow = plan.rowRange?.[1] ?? plan.rows.length;
    for (let row = firstRow; row < endRow; row++) for (const segment of plan.rows[row]!) {
      const perspective = segment.source?.options?.perspective;
      if (!perspective) continue;
      const first = perspective.offset >>> 3, end = Math.ceil((perspective.offset + segment.count) / 8);
      const range = ranges.get(perspective.data);
      if (range) { range.first = Math.min(first, range.first); range.end = Math.max(end, range.end); }
      else ranges.set(perspective.data, { first, end, base: 0 });
    }
  }
  let length = 0;
  for (const range of ranges.values()) { range.base = length; length += (range.end - range.first) * block.stride; }
  return { length: Math.max(1, length), ranges };
}

const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** Static read-only tip pyramid bindings for direct GPU affine sampling without CPU row plans. */
export const tipPyramidLayout = tgpu.bindGroupLayout({
  pixels: { storage: d.arrayOf(d.u32), access: 'readonly' },
  sizes: { storage: d.arrayOf(d.vec4u), access: 'readonly' }
});

/** Compact per-stamp affine descriptor for direct GPU sampling against {@link tipPyramidLayout}. */
export type PackedAffineTip = {
  /** Integer document bounds `[left, top, right, bottom]` matching the polygon scan extents. */
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** Document integer origin used to keep GPU local offsets small at large coordinates. */
  originX: number;
  originY: number;
  /** Inverse affine u-axis: `[uAtOrigin, du_dx, du_dy, 0]`. */
  u0: number;
  duDx: number;
  duDy: number;
  /** Inverse affine v-axis: `[vAtOrigin, dv_dx, dv_dy, 0]`. */
  v0: number;
  dvDx: number;
  dvDy: number;
  /** Left polygon edge segments relative to `(originX, originY)`: `(x0, dx0, x1AtSplit, dx1)`. */
  l0x: number;
  l0dx: number;
  l1x: number;
  l1dx: number;
  /** Right polygon edge segments relative to `(originX, originY)`: `(x0, dx0, x1AtSplit, dx1)`. */
  r0x: number;
  r0dx: number;
  r1x: number;
  r1dx: number;
  /** Row offset relative to `originY` where the left/right edge switches to its second segment. */
  lSplit: number;
  rSplit: number;
  /** Packed bitfield: `level | (weight << 4) | (bias << 13) | (flags << 14)`. */
  packedSampling: number;
};

/**
 * Compiles one affine sampled tip into a compact inverse-affine + 4-edge span GPU descriptor without scanning rows.
 * Walks the 4 quad edges identically to `writeTipPolygon` so rotated/extrapolated edge spans match the reference.
 * Returns undefined for perspective-projected or degenerate quads, which require the general row planner.
 */
export function packAffineTip(
  tip: ReturnType<typeof sampledTipTransform>,
  levelCount: number,
  secondary = false
): PackedAffineTip | undefined {
  const quad = tip.quad;
  if (quad.length !== 4) {
    return undefined;
  }

  for (let i = 0; i < 4; i++) {
    if (quad[i]![4] !== undefined) {
      return undefined;
    }
  }

  const v0 = quad[0]!;
  const v1 = quad[1]!;
  const v2 = quad[2]!;
  const v3 = quad[3]!;
  const ex1 = v1[0] - v0[0];
  const ey1 = v1[1] - v0[1];
  const ex2 = v3[0] - v0[0];
  const ey2 = v3[1] - v0[1];
  const det = ex1 * ey2 - ey1 * ex2;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-6) {
    return undefined;
  }

  // Confirm the four vertices form an affine parallelogram.
  if (Math.abs(v2[0] - v1[0] - ex2) > 1e-2 || Math.abs(v2[1] - v1[1] - ey2) > 1e-2) {
    return undefined;
  }

  const du1 = v1[2] - v0[2];
  const dv1 = v1[3] - v0[3];
  const du2 = v3[2] - v0[2];
  const dv2 = v3[3] - v0[3];
  const invDet = 1 / det;
  const duDx = (ey2 * du1 - ey1 * du2) * invDet;
  const duDy = (-ex2 * du1 + ex1 * du2) * invDet;
  const dvDx = (ey2 * dv1 - ey1 * dv2) * invDet;
  const dvDy = (-ex2 * dv1 + ex1 * dv2) * invDet;

  const originX = tip.bounds.left;
  const originY = tip.bounds.top;
  const ox = originX - v0[0];
  const oy = originY - v0[1];
  const u0 = v0[2] + ox * duDx + oy * duDy;
  const v0s = v0[3] + ox * dvDx + oy * dvDy;

  const sampling = tipSamplingLevel(tip.scale, levelCount - 1);
  const boundary = 65536 >> sampling.level;
  const weight = sampling.blend
    ? Math.max(0, Math.min(255, Math.trunc((boundary - sampling.fixed) * (255 / (boundary - (boundary >> 1))) + 0.5))) + 1
    : 0;
  const axisAligned = tip.axisAligned && Math.abs(duDy) < 1e-7 && Math.abs(dvDx) < 1e-7;
  const nativeAxis =
    axisAligned &&
    !secondary &&
    !sampling.blend &&
    sampling.level === 0 &&
    Math.round(duDx * 65536) === 65536 &&
    Math.round(dvDy * 65536) === 65536;
  const copy =
    nativeAxis && (((Math.floor(u0 * 65536 + 0.5) | Math.floor(v0s * 65536 + 0.5)) & 65280) === 0);
  const bias = nativeAxis && !copy ? 0 : 1;
  const flags = Number(copy) | (Number(secondary) << 1) | (Number(axisAligned) << 2);
  const packedSampling = (sampling.level & 15) | ((weight & 511) << 4) | ((bias & 1) << 13) | ((flags & 15) << 14);

  let topVertex = 0;
  let minimum = v0[1];
  let maximum = minimum;
  for (let i = 1; i < 4; i++) {
    const y = quad[i]![1];
    if (y < minimum) {
      minimum = y;
      topVertex = i;
    }

    if (y > maximum) {
      maximum = y;
    }
  }

  let l0x = 0;
  let l0dx = 0;
  let l1x = 0;
  let l1dx = 0;
  let lSplit = 0x3fffffff;
  let r0x = 0;
  let r0dx = 0;
  let r1x = 0;
  let r1dx = 0;
  let rSplit = 0x3fffffff;
  let lCount = 0;
  let rCount = 0;
  let rowStart = 0x7fffffff;
  let rowEnd = -0x7fffffff;

  if (minimum !== maximum) {
    let row = Math.floor(minimum);
    const thin = Math.floor(maximum + 0.5) === row;
    let remaining = 4;
    let previous = topVertex;
    let next = topVertex;
    let leftEnd = row - 1;
    let rightEnd = row - 1;
    let leftY = row - 1;
    let rightY = row - 1;
    let leftFromX = 0;
    let leftFromY = 0;
    let leftDx = 0;
    let leftId = -1;
    let rightFromX = 0;
    let rightFromY = 0;
    let rightDx = 0;
    let rightId = -1;
    let lastLeftId = -1;
    let lastRightId = -1;

    do {
      if (leftEnd <= row) {
        do {
          const from = previous;
          previous = (previous + 3) & 3;
          const fromV = quad[from]!;
          const toV = quad[previous]!;
          const toY = toV[1];
          if (toY <= fromV[1]) {
            leftEnd--;
          } else {
            leftDx = (toV[0] - fromV[0]) / (toY - fromV[1]);
            leftFromX = fromV[0];
            leftFromY = fromV[1];
            leftId = from;
            leftEnd = thin ? Math.ceil(toY) : Math.floor(toY + 0.5);
            leftY = toY;
          }

          remaining--;
        } while (leftEnd <= row && remaining !== 0);
      }

      if (rightEnd <= row && remaining !== 0) {
        do {
          const from = next;
          next = (next + 1) & 3;
          const fromV = quad[from]!;
          const toV = quad[next]!;
          const toY = toV[1];
          if (toY <= fromV[1]) {
            rightEnd--;
          } else {
            rightDx = (toV[0] - fromV[0]) / (toY - fromV[1]);
            rightFromX = fromV[0];
            rightFromY = fromV[1];
            rightId = from;
            rightEnd = thin ? Math.ceil(toY) : Math.floor(toY + 0.5);
            rightY = toY;
          }

          remaining--;
        } while (rightEnd <= row && remaining !== 0);
      }

      let count = Math.min(leftEnd, rightEnd) - row;
      if (remaining === 0 && !thin) {
        const endY = Math.min(leftY, rightY);
        if (Math.ceil(endY) !== Math.floor(endY + 0.5)) {
          count = Math.max(count, 0) + 1;
        }
      }

      count = Math.max(count, 0);
      if (count > 0) {
        if (row < rowStart) {
          rowStart = row;
        }

        rowEnd = row + count;
        if (leftId !== lastLeftId) {
          if (lCount === 0) {
            l0x = leftDx * (originY - leftFromY) + (leftFromX - originX);
            l0dx = leftDx;
            lCount = 1;
          } else if (lCount === 1) {
            lSplit = row - originY;
            l1x = leftDx * (row - leftFromY) + (leftFromX - originX);
            l1dx = leftDx;
            lCount = 2;
          } else {
            return undefined;
          }

          lastLeftId = leftId;
        }

        if (rightId !== lastRightId) {
          if (rCount === 0) {
            r0x = rightDx * (originY - rightFromY) + (rightFromX - originX);
            r0dx = rightDx;
            rCount = 1;
          } else if (rCount === 1) {
            rSplit = row - originY;
            r1x = rightDx * (row - rightFromY) + (rightFromX - originX);
            r1dx = rightDx;
            rCount = 2;
          } else {
            return undefined;
          }

          lastRightId = rightId;
        }
      }

      if (remaining === 0) {
        break;
      }

      row += count;
    } while (row < tip.bounds.bottom);
  }

  if (lCount === 0 || rCount === 0) {
    return {
      left: 0,
      top: 0,
      right: 0,
      bottom: 0,
      originX,
      originY,
      u0,
      duDx,
      duDy,
      v0: v0s,
      dvDx,
      dvDy,
      l0x: 0,
      l0dx: 0,
      l1x: 0,
      l1dx: 0,
      r0x: 0,
      r0dx: 0,
      r1x: 0,
      r1dx: 0,
      lSplit: 0x3fffffff,
      rSplit: 0x3fffffff,
      packedSampling
    };
  }

  if (lCount === 1) {
    l1x = l0x;
    l1dx = l0dx;
  }

  if (rCount === 1) {
    r1x = r0x;
    r1dx = r0dx;
  }

  const top = Math.max(tip.bounds.top, rowStart);
  const bottom = Math.min(tip.bounds.bottom, rowEnd + Number(axisAligned && !secondary && !copy));
  const left = axisAligned ? Math.max(tip.bounds.left, Math.floor(Math.min(l0x, r0x) + originX)) : tip.bounds.left;
  const right = axisAligned
    ? Math.min(tip.bounds.right + Number(secondary), Math.ceil(Math.max(l0x, r0x) + originX) + 1 + Number(secondary))
    : secondary
      ? tip.bounds.right
      : Math.max(tip.bounds.left, tip.bounds.right - 1);

  return {
    left,
    top,
    right,
    bottom,
    originX,
    originY,
    u0,
    duDx,
    duDy,
    v0: v0s,
    dvDx,
    dvDy,
    l0x,
    l0dx,
    l1x,
    l1dx,
    r0x,
    r0dx,
    r1x,
    r1dx,
    lSplit,
    rSplit,
    packedSampling
  };
}

/**
 * Evaluates an affine sampled tip directly at document integer pixel `(docX, docY)` using exact 4-edge span clipping,
 * fixed-point DDA row stepping, and 16.16 pyramid sampling against {@link tipPyramidLayout}, matching `tipPolygon` +
 * `tipScan` without CPU row plans or GPU span scans.
 */
export const sampleAffineTipByte = tgpu.fn(
  [d.i32, d.i32, d.i32, d.i32, d.vec4f, d.vec4f, d.vec4f, d.vec4f, d.vec4i],
  d.u32
)((docX, docY, originX, originY, uAxis, vAxis, edgeL, edgeR, sampling) => {
  'use gpu';
  const ix = docX - originX;
  const iy = docY - originY;
  const packed = d.u32(sampling.x);
  const level = packed & d.u32(15);
  const weight = d.i32((packed >> 4) & d.u32(511));
  const bias = d.i32((packed >> 13) & d.u32(1));
  const flags = (packed >> 14) & d.u32(15);
  const isSecondary = (flags & d.u32(2)) !== d.u32(0);
  const isAxis = (flags & d.u32(4)) !== d.u32(0);

  let spanStart = sampling.w;
  if (!isAxis) {
    const useL1 = iy >= sampling.y;
    const lyL = d.f32(std.select(iy, iy - sampling.y, useL1));
    const xL = std.select(std.fma(edgeL.y, lyL, edgeL.x), std.fma(edgeL.w, lyL, edgeL.z), useL1);

    const useR1 = iy >= sampling.z;
    const lyR = d.f32(std.select(iy, iy - sampling.z, useR1));
    const xR = std.select(std.fma(edgeR.y, lyR, edgeR.x), std.fma(edgeR.w, lyR, edgeR.z), useR1);

    const xA = std.min(xL, xR);
    const xB = std.max(xL, xR);
    spanStart = std.max(d.i32(0), d.i32(std.clamp(std.floor(xA), d.f32(-1000000), d.f32(1000000))));
    const spanEnd = d.i32(std.clamp(std.ceil(xB), d.f32(-1000000), d.f32(1000000)));
    if (ix < spanStart || std.select(ix >= spanEnd, ix > spanEnd, isSecondary)) {
      return d.u32(0);
    }
  }

  const startLx = d.f32(spanStart);
  const ly = d.f32(iy);
  const col = ix - spanStart;
  let px = d.i32(0);
  let py = d.i32(0);
  if (isAxis) {
    const startU = std.fma(uAxis.y, startLx, uAxis.x);
    px =
      d.i32(std.clamp(std.floor(startU * 65536 + 0.5), d.f32(-2000000000), d.f32(2000000000))) +
      col * d.i32(std.clamp(std.floor(uAxis.y * 65536 + 0.5), d.f32(-2000000000), d.f32(2000000000)));
    py =
      d.i32(std.clamp(std.floor(vAxis.x * 65536 + 0.5), d.f32(-2000000000), d.f32(2000000000))) +
      iy * d.i32(std.clamp(std.floor(vAxis.z * 65536 + 0.5), d.f32(-2000000000), d.f32(2000000000)));
  } else {
    const startU = std.fma(uAxis.y, startLx, std.fma(uAxis.z, ly, uAxis.x));
    const startV = std.fma(vAxis.y, startLx, std.fma(vAxis.z, ly, vAxis.x));
    px =
      d.i32(std.clamp(std.trunc(startU * 65536), d.f32(-2000000000), d.f32(2000000000))) +
      col * d.i32(std.clamp(std.trunc(uAxis.y * 65536), d.f32(-2000000000), d.f32(2000000000)));
    py =
      d.i32(std.clamp(std.trunc(startV * 65536), d.f32(-2000000000), d.f32(2000000000))) +
      col * d.i32(std.clamp(std.trunc(vAxis.y * 65536), d.f32(-2000000000), d.f32(2000000000)));
  }

  if ((flags & d.u32(1)) !== d.u32(0)) {
    return d.u32(tipPyramidPixel(level, px >> 16, py >> 16));
  }

  let value = tipPyramidLevel(level, px, py, bias);
  if (weight !== 0) {
    const fineRow = py >> (level + 16);
    if (!isSecondary && vAxis.y === 0 && (fineRow < -1 || fineRow >= d.i32(tipPyramidLayout.$.sizes[level]!.y))) {
      return d.u32(0);
    }

    const coarse = tipPyramidLevel(level + 1, px, py, 1);
    value += ((coarse - value) * weight) >> 8;
  }

  return d.u32(std.max(0, value));
});

const tipPyramidLevel = tgpu.fn([d.u32, d.i32, d.i32, d.i32], d.i32)((level, x, y, bias) => {
  'use gpu';
  const size = tipPyramidLayout.$.sizes[level]!;
  const w = d.i32(size.x);
  const h = d.i32(size.y);
  const ix = x >> (level + 16);
  const iy = y >> (level + 16);
  if (ix < -1 || iy < -1 || ix >= w || iy >= h) {
    return d.i32(0);
  }

  const fx = ((x >> (level + 8)) & 255) + bias;
  const fy = ((y >> (level + 8)) & 255) + bias;
  const base = size.z;
  const widthU = size.x;

  let a = d.i32(0);
  let b = d.i32(0);
  let c = d.i32(0);
  let e = d.i32(0);

  if (ix >= 0 && ix + 1 < w) {
    // Interior fast path: load each horizontal pair from one u32 word whenever both bytes share a word.
    const ux = d.u32(ix);
    if (iy >= 0) {
      const off0 = base + d.u32(iy) * widthU + ux;
      const lane0 = off0 & d.u32(3);
      const wordIdx0 = off0 >> d.u32(2);
      const word0 = tipPyramidLayout.$.pixels[wordIdx0]!;
      a = d.i32((word0 >> (lane0 * d.u32(8))) & d.u32(255));
      if (lane0 !== d.u32(3)) {
        b = d.i32((word0 >> ((lane0 + d.u32(1)) * d.u32(8))) & d.u32(255));
      } else {
        b = d.i32(tipPyramidLayout.$.pixels[wordIdx0 + d.u32(1)]! & d.u32(255));
      }
    }

    if (iy + 1 < h) {
      const off1 = base + d.u32(iy + 1) * widthU + ux;
      const lane1 = off1 & d.u32(3);
      const wordIdx1 = off1 >> d.u32(2);
      const word1 = tipPyramidLayout.$.pixels[wordIdx1]!;
      c = d.i32((word1 >> (lane1 * d.u32(8))) & d.u32(255));
      if (lane1 !== d.u32(3)) {
        e = d.i32((word1 >> ((lane1 + d.u32(1)) * d.u32(8))) & d.u32(255));
      } else {
        e = d.i32(tipPyramidLayout.$.pixels[wordIdx1 + d.u32(1)]! & d.u32(255));
      }
    }
  } else {
    if (iy >= 0) {
      const row0 = base + d.u32(iy) * widthU;
      if (ix >= 0) {
        const offA = row0 + d.u32(ix);
        a = d.i32((tipPyramidLayout.$.pixels[offA >> d.u32(2)]! >> ((offA & d.u32(3)) * d.u32(8))) & d.u32(255));
      }

      if (ix + 1 < w) {
        const offB = row0 + d.u32(ix + 1);
        b = d.i32((tipPyramidLayout.$.pixels[offB >> d.u32(2)]! >> ((offB & d.u32(3)) * d.u32(8))) & d.u32(255));
      }
    }

    if (iy + 1 < h) {
      const row1 = base + d.u32(iy + 1) * widthU;
      if (ix >= 0) {
        const offC = row1 + d.u32(ix);
        c = d.i32((tipPyramidLayout.$.pixels[offC >> d.u32(2)]! >> ((offC & d.u32(3)) * d.u32(8))) & d.u32(255));
      }

      if (ix + 1 < w) {
        const offE = row1 + d.u32(ix + 1);
        e = d.i32((tipPyramidLayout.$.pixels[offE >> d.u32(2)]! >> ((offE & d.u32(3)) * d.u32(8))) & d.u32(255));
      }
    }
  }

  const top = a + (((b - a) * fx) >> 8);
  const bottom = c + (((e - c) * fx) >> 8);
  return top + (((bottom - top) * fy) >> 8);
});

const tipPyramidPixel = tgpu.fn([d.u32, d.i32, d.i32], d.i32)((level, x, y) => {
  'use gpu';
  const size = tipPyramidLayout.$.sizes[level]!;
  if (x < 0 || y < 0 || x >= d.i32(size.x) || y >= d.i32(size.y)) {
    return d.i32(0);
  }

  const offset = size.z + d.u32(y) * size.x + d.u32(x);
  return d.i32((tipPyramidLayout.$.pixels[offset >> 2]! >> ((offset & 3) * 8)) & 255);
});

/** Packs the same fixed-point affine fields as the general span compiler. */
function packAffineSpan(words: Uint32Array, at: number, start: number, count: number, source: TipRasterSpan, advance: number) {
  const o = tipSpanOffsets, sampling = source.sampling;
  const boundary = 65536 >> sampling.level;
  words[at + o.start] = start; words[at + o.count] = count;
  words[at + o.x] = source.x + source.dx * advance; words[at + o.y] = source.y + source.dy * advance;
  words[at + o.dx] = source.dx; words[at + o.dy] = source.dy;
  words[at + o.level] = sampling.level;
  words[at + o.weight] = sampling.blend ? Math.max(0, Math.min(255, Math.trunc(
    (boundary - sampling.fixed) * (255 / (boundary - (boundary >> 1))) + .5))) + 1 : 0;
  words[at + o.bias] = source.options?.fractionBias ?? 1;
  words[at + o.mode] = Number(source.options?.allowCopy !== false && !sampling.blend && sampling.level === 0 &&
    source.dx === 65536 && source.dy === 0 && ((words[at + o.x]! | words[at + o.y]!) & 65280) === 0);
  words[at + o.clear] = 0;
  words[at + o.generalAffine] = Number(source.options?.rowSpecialization === false);
}

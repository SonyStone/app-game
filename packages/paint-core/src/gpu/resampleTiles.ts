import { d, std, tgpu, type TgpuRoot } from 'typegpu';
import { attempt, unwrapResult } from '../asyncResult';
import { TILE_SIZE } from '../brush';
import { TILE_BYTES, tileCoordinates, unpackTile } from '../tilePixels';
import type { FloatingPixels } from './floatingPixels';

/**
 * Full quality Catmull-Rom resampling with an inverse matrix or an ordered mesh of x,y,u,v triangles.
 * Mesh targets carry offsets into the shared vertex array. UVs span the source bounds from zero to one.
 * `write` consumes one borrowed RGBA tile synchronously (coverage is replicated across channels).
 * Returns false without emitting anything for unsupported projections or footprints exceeding the batch budget.
 */
export type ResampleTiles = (
  source: { tiles: ReadonlyMap<string, Uint8Array>; channels: 1 | 4 },
  mapping: FloatingPixels['matrix'] | WarpMesh,
  targets: ReadonlyMap<string, Target>,
  write: (key: string, pixels: Uint8Array) => void
) => Promise<boolean>;

type WarpMesh = { triangles: Float64Array; bounds: FloatingPixels['bounds'] };
type Target = { area: FloatingPixels['bounds']; triangles?: ReadonlySet<number> };

/**
 * Reuse a bounded window of source tiles, dispatching up to eight independent destinations per readback.
 * All large coordinates are reduced to tile-local offsets in double precision before the shader sees them.
 */
export function createTileResampler(root: TgpuRoot): ResampleTiles {
  const pipeline = root.createComputePipeline({ compute: resample });
  const warpPipeline = root.createComputePipeline({ compute: resampleWarp });
  return async ({ tiles: source, channels }, mapping, targets, write) => {
    const mesh = 'triangles' in mapping ? mapping : undefined;
    const windows = new Map<string, WindowOrigin>();
    let triangleCapacity = 1,
      referenceCapacity = 1;
    for (const [key, target] of targets) {
      const origin = 'triangles' in mapping ? warpWindow(mapping, target) : affineWindow(mapping, key);
      if (!origin) {
        return false;
      }
      triangleCapacity = Math.max(triangleCapacity, target.triangles?.size ?? 0);
      referenceCapacity = Math.max(referenceCapacity, origin.references);
      windows.set(key, origin);
    }

    const { device } = root;
    const capacity = Math.min(batchSize * 16, Math.max(1, source.size));
    const atlas = root
      .createTexture({ size: [TILE_SIZE, TILE_SIZE, capacity], format: channels === 4 ? 'rgba8unorm' : 'r8unorm' })
      .$usage('sampled');
    const plans = root.createBuffer(d.arrayOf(plan, batchSize)).$usage('storage');
    const output = root.createBuffer(d.arrayOf(d.u32, batchSize * TILE_SIZE ** 2)).$usage('storage');
    // Queue the next dispatch before packing the previous readback. The atlas and output are
    // shared in submission order. Only the mapped staging buffers need to alternate.
    const readbacks = Array.from({ length: targets.size > batchSize ? 2 : 1 }, () =>
      device.createBuffer({
        size: batchSize * TILE_BYTES,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
      })
    );
    const warp = mesh && createWarpBatch(root, mesh, triangleCapacity, referenceCapacity);
    try {
      const bindings = root.createBindGroup(layout, { plans, output, atlas: atlas.createView(d.texture2dArray()) });
      const resident = new Map<string, number>();
      const free = Array.from({ length: capacity }, (_, index) => index);
      const keys = [...targets.keys()];
      let pending: (() => Promise<void>) | undefined;
      for (let first = 0; first < keys.length; first += batchSize) {
        const batch = keys.slice(first, first + batchSize);
        const needed = new Map<string, Uint8Array>();
        const entries = batch.map((key) => {
          const [tx, ty] = tileCoordinates(key);
          const x = tx * TILE_SIZE,
            y = ty * TILE_SIZE;
          const { column, row, origin, dx, dy } = windows.get(key)!;
          const window = Array.from({ length: 16 }, (_, k) => {
            const id = `${column + (k % 4)},${row + Math.floor(k / 4)}`;
            const data = source.get(id);
            if (data) {
              needed.set(id, data);
            }
            return id;
          });
          const { area } = targets.get(key)!;
          return {
            origin,
            dx,
            dy,
            sourceClip:
              mesh && channels === 1
                ? d.vec4f(
                    mesh.bounds.left - column * TILE_SIZE,
                    mesh.bounds.top - row * TILE_SIZE,
                    mesh.bounds.right - column * TILE_SIZE,
                    mesh.bounds.bottom - row * TILE_SIZE
                  )
                : d.vec4f(0, 0, 4 * TILE_SIZE, 4 * TILE_SIZE),
            clip: d.vec4f(area.left - x, area.top - y, area.right - x, area.bottom - y),
            channels,
            window
          };
        });

        for (const [id, data] of needed) {
          if (resident.has(id)) {
            continue;
          }
          if (!free.length) {
            for (const [previous, slot] of resident) {
              if (!needed.has(previous)) {
                resident.delete(previous);
                free.push(slot);
              }
            }
          }
          const slot = free.pop()!;
          device.queue.writeTexture(
            { texture: root.unwrap(atlas), origin: [0, 0, slot] },
            channels === 4 ? unpackTile(data) : (data as Uint8Array<ArrayBuffer>),
            { bytesPerRow: TILE_SIZE * channels },
            [TILE_SIZE, TILE_SIZE]
          );
          resident.set(id, slot);
        }

        plans.write(
          entries.map(({ window, ...entry }) => ({ ...entry, slots: window.map((key) => resident.get(key) ?? -1) }))
        );
        const encoder = device.createCommandEncoder();
        const kernel = warp ? warpPipeline.with(warp.upload(batch, targets, windows)) : pipeline;
        kernel
          .with(bindings)
          .with(encoder)
          .dispatchWorkgroups(TILE_SIZE / 8, TILE_SIZE / 8, batch.length);
        const bytes = batch.length * TILE_BYTES;
        const readback = readbacks[(first / batchSize) % 2]!;
        encoder.copyBufferToBuffer(root.unwrap(output), 0, readback, 0, bytes);
        device.queue.submit([encoder.finish()]);
        const ready = attempt(() => readback.mapAsync(GPUMapMode.READ, 0, bytes));
        if (pending) {
          await pending();
        }
        pending = async () => {
          unwrapResult(await ready);
          const mapped = readback.getMappedRange(0, bytes);
          batch.forEach((key, k) => write(key, new Uint8Array(mapped, k * TILE_BYTES, TILE_BYTES)));
          readback.unmap();
        };
      }
      await pending?.();
      return true;
    } finally {
      warp?.destroy();
      for (const readback of readbacks) {
        readback.destroy();
      }
      output.destroy();
      plans.destroy();
      atlas.destroy();
    }
  };
}

/** Reserve three extra taps for the filter. An unaligned span of three tiles can straddle four. */
function affineWindow(inverse: FloatingPixels['matrix'], key: string) {
  const [a, b, c, d2, e, f, g, h, i] = inverse;
  const span = Math.max(Math.abs(a) + Math.abs(b), Math.abs(d2) + Math.abs(e));
  if (g || h || i !== 1 || span * (TILE_SIZE - 1) + 4 > 3 * TILE_SIZE) {
    return undefined;
  }

  const [tx, ty] = tileCoordinates(key);
  const x = tx * TILE_SIZE + 0.5,
    y = ty * TILE_SIZE + 0.5;
  const u = a * x + b * y + c - 0.5;
  const v = d2 * x + e * y + f - 0.5;
  const column = Math.floor((u + (Math.min(a, 0) + Math.min(b, 0)) * (TILE_SIZE - 1) - 1) / TILE_SIZE);
  const row = Math.floor((v + (Math.min(d2, 0) + Math.min(e, 0)) * (TILE_SIZE - 1) - 1) / TILE_SIZE);
  return {
    column,
    row,
    references: 0,
    origin: d.vec2f(u - column * TILE_SIZE, v - row * TILE_SIZE),
    dx: d.vec2f(a, d2),
    dy: d.vec2f(b, e)
  };
}

type WindowOrigin = NonNullable<ReturnType<typeof affineWindow>>;

/** Preflight the entire mesh before emitting any tiles, including both sides of a fold. */
function warpWindow({ triangles, bounds }: WarpMesh, target: Target) {
  const offsets = target.triangles;
  if (!offsets?.size || offsets.size > 8192) {
    return undefined;
  }

  let left = 1,
    top = 1,
    right = 0,
    bottom = 0;
  let references = 0;
  for (const offset of offsets) {
    // Upper bound on bins crossed, including partial bins on both ends of each axis.
    const x = binSpan(triangles[offset]!, triangles[offset + 4]!, triangles[offset + 8]!);
    const y = binSpan(triangles[offset + 1]!, triangles[offset + 5]!, triangles[offset + 9]!);
    references += x * y;
    if (references > 65536) {
      return undefined;
    }

    for (let i = offset; i < offset + 12; i += 4) {
      const u = triangles[i + 2]!,
        v = triangles[i + 3]!;
      left = Math.min(left, u);
      right = Math.max(right, u);
      top = Math.min(top, v);
      bottom = Math.max(bottom, v);
    }
  }

  const width = bounds.right - bounds.left,
    height = bounds.bottom - bounds.top;
  const column = Math.floor((bounds.left + left * width - 1.5) / TILE_SIZE);
  const row = Math.floor((bounds.top + top * height - 1.5) / TILE_SIZE);
  if (
    bounds.left + right * width + 1.5 >= (column + 4) * TILE_SIZE ||
    bounds.top + bottom * height + 1.5 >= (row + 4) * TILE_SIZE
  ) {
    return undefined;
  }
  return { column, row, references, origin: d.vec2f(), dx: d.vec2f(), dy: d.vec2f() };
}

function binSpan(a: number, b: number, c: number) {
  return Math.min(binsAcross, Math.floor(Math.max(a, b, c) / binSize) - Math.floor(Math.min(a, b, c) / binSize) + 1);
}

const batchSize = 8;
const binSize = 8;
const binsAcross = TILE_SIZE / binSize;
const binsPerTile = binsAcross ** 2;

const plan = d.struct({
  origin: d.vec2f,
  dx: d.vec2f,
  dy: d.vec2f,
  clip: d.vec4f,
  sourceClip: d.vec4f,
  channels: d.u32,
  slots: d.arrayOf(d.i32, 16)
});
const layout = tgpu.bindGroupLayout({
  plans: { storage: d.arrayOf(plan), access: 'readonly' },
  atlas: { texture: d.texture2dArray() },
  output: { storage: d.arrayOf(d.u32), access: 'mutable' }
});

/** Same cubic weights as the document edit's CPU sampler. */
const weights = tgpu.fn(
  [d.f32],
  d.vec4f
)((t) => {
  'use gpu';
  const t2 = t * t;
  const t3 = t2 * t;
  return std.mul(d.vec4f(-t3 + 2 * t2 - t, 3 * t3 - 5 * t2 + 2, -3 * t3 + 4 * t2 + t, t3 - t2), 0.5);
});

const resample = tgpu.computeFn({ workgroupSize: [8, 8], in: { id: d.builtin.globalInvocationId } })(({ id }) => {
  'use gpu';
  const tile = layout.$.plans[id.z]!;
  const p = d.vec2f(id.xy);
  const index = (id.z * TILE_SIZE + id.y) * TILE_SIZE + id.x;
  if (p.x < tile.clip.x || p.y < tile.clip.y || p.x >= tile.clip.z || p.y >= tile.clip.w) {
    layout.$.output[index] = 0;
    return;
  }
  const uv = std.add(tile.origin, std.add(std.mul(tile.dx, p.x), std.mul(tile.dy, p.y)));
  layout.$.output[index] = std.pack4x8unorm(sample(id.z, uv));
});

const sample = tgpu.fn(
  [d.u32, d.vec2f],
  d.vec4f
)((id, uv) => {
  'use gpu';
  const tile = layout.$.plans[id]!;
  const base = std.sub(d.vec2u(std.max(std.floor(uv), d.vec2f(1))), d.vec2u(1));
  const wx = weights(std.fract(uv.x));
  const wy = weights(std.fract(uv.y));
  let color = d.vec4f();
  for (let y = d.u32(0); y < 4; y++) {
    for (let x = d.u32(0); x < 4; x++) {
      const q = std.add(base, d.vec2u(x, y));
      const slot = tile.slots[d.u32(q.y / TILE_SIZE) * 4 + d.u32(q.x / TILE_SIZE)]!;
      if (
        slot >= 0 &&
        (tile.channels === 4 ||
          (d.f32(q.x) >= tile.sourceClip.x &&
            d.f32(q.x) < tile.sourceClip.z &&
            d.f32(q.y) >= tile.sourceClip.y &&
            d.f32(q.y) < tile.sourceClip.w))
      ) {
        const texel = d.vec2i(d.i32(q.x % TILE_SIZE), d.i32(q.y % TILE_SIZE));
        const value = std.textureLoad(layout.$.atlas, texel, slot, 0);
        color = std.add(color, std.mul(std.select(value, d.vec4f(value.x), tile.channels === 1), wx[x]! * wy[y]!));
      }
    }
  }
  const alpha = std.clamp(color.w, 0, 1);
  return std.clamp(color, d.vec4f(0), d.vec4f(alpha));
});

const warpLayout = tgpu.bindGroupLayout({
  vertices: { storage: d.arrayOf(d.vec4f), access: 'readonly' },
  bins: { storage: d.arrayOf(d.u32), access: 'readonly' }
});

/**
 * Each 8 × 8 workgroup reads only the triangles crossing its bin. Keep mesh order within every
 * list so folds use source-over in the same order as the CPU without concurrent pixel writes.
 */
function createWarpBatch(
  root: TgpuRoot,
  { triangles: t, bounds }: WarpMesh,
  maxTriangles: number,
  maxReferences: number
) {
  const vertices = root.createBuffer(d.arrayOf(d.vec4f, batchSize * maxTriangles * 3)).$usage('storage');
  const bins = root.createBuffer(d.arrayOf(d.u32, batchSize * (maxReferences + binsPerTile) + 1)).$usage('storage');
  const bindings = root.createBindGroup(warpLayout, { vertices, bins });
  const data = new Float32Array(batchSize * maxTriangles * 12);
  const indices = new Uint32Array(batchSize * (maxReferences + binsPerTile) + 1);
  const lists = Array.from({ length: binsPerTile }, (): number[] => []);
  const width = bounds.right - bounds.left,
    height = bounds.bottom - bounds.top;
  return {
    upload(keys: string[], targets: ReadonlyMap<string, Target>, windows: ReadonlyMap<string, WindowOrigin>) {
      let cursor = 0,
        bin = 0,
        end = keys.length * binsPerTile + 1;
      indices[0] = end;
      for (const key of keys) {
        const [tx, ty] = tileCoordinates(key);
        const { column, row } = windows.get(key)!;
        const u = bounds.left - column * TILE_SIZE - 0.5;
        const v = bounds.top - row * TILE_SIZE - 0.5;
        for (const offset of [...targets.get(key)!.triangles!].sort((a, b) => a - b)) {
          const first = cursor;
          for (let i = offset; i < offset + 12; i += 4) {
            data[cursor++] = t[i]! - tx * TILE_SIZE;
            data[cursor++] = t[i + 1]! - ty * TILE_SIZE;
            data[cursor++] = u + t[i + 2]! * width;
            data[cursor++] = v + t[i + 3]! * height;
          }

          const ax = data[first]!,
            ay = data[first + 1]!,
            bx = data[first + 4]!,
            by = data[first + 5]!,
            cx = data[first + 8]!,
            cy = data[first + 9]!;
          if ((bx - ax) * (cy - ay) < (by - ay) * (cx - ax)) {
            for (let i = first + 4; i < first + 8; i++) {
              const swap = data[i]!;
              data[i] = data[i + 4]!;
              data[i + 4] = swap;
            }
          }
          const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx) / binSize));
          const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy) / binSize));
          const x1 = Math.min(binsAcross, Math.ceil(Math.max(ax, bx, cx) / binSize));
          const y1 = Math.min(binsAcross, Math.ceil(Math.max(ay, by, cy) / binSize));
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              lists[y * binsAcross + x]!.push(first / 4);
            }
          }
        }
        for (const list of lists) {
          indices.set(list, end);
          end += list.length;
          indices[++bin] = end;
          list.length = 0;
        }
      }
      root.device.queue.writeBuffer(root.unwrap(vertices), 0, data, 0, cursor);
      root.device.queue.writeBuffer(root.unwrap(bins), 0, indices, 0, end);
      return bindings;
    },
    destroy() {
      bins.destroy();
      vertices.destroy();
    }
  };
}

/** Both triangles sharing an edge evaluate it from the same endpoint to avoid float32 cracks. */
const edge = tgpu.fn(
  [d.vec2f, d.vec2f, d.vec2f],
  d.f32
)((a, b, p) => {
  'use gpu';
  const delta = std.sub(b, a);
  const inclusive = delta.y > 0 || (delta.y === 0 && delta.x < 0);
  const q = std.sub(p, std.select(b, a, inclusive));
  const value = delta.x * q.y - delta.y * q.x;
  return std.select(value, -1, value === 0 && !inclusive);
});

const resampleWarp = tgpu.computeFn({
  workgroupSize: [binSize, binSize],
  in: { id: d.builtin.globalInvocationId, group: d.builtin.workgroupId }
})(({ id, group }) => {
  'use gpu';
  const clip = layout.$.plans[id.z]!.clip;
  const p = std.add(d.vec2f(id.xy), d.vec2f(0.5));
  const index = (id.z * TILE_SIZE + id.y) * TILE_SIZE + id.x;
  let result = d.vec4f();
  if (p.x >= clip.x && p.y >= clip.y && p.x < clip.z && p.y < clip.w) {
    const bin = group.z * binsPerTile + group.y * binsAcross + group.x;
    const end = warpLayout.$.bins[bin + 1]!;
    for (let i = warpLayout.$.bins[bin]!; i < end; i++) {
      const offset = warpLayout.$.bins[i]!;
      const a = warpLayout.$.vertices[offset]!;
      const b = warpLayout.$.vertices[offset + 1]!;
      const c = warpLayout.$.vertices[offset + 2]!;
      const wa = edge(b.xy, c.xy, p);
      const wb = edge(c.xy, a.xy, p);
      const wc = edge(a.xy, b.xy, p);
      const area = wa + wb + wc;
      if (wa >= 0 && wb >= 0 && wc >= 0 && area > 1e-12) {
        const uv = std.add(
          a.zw,
          std.mul(std.add(std.mul(std.sub(b.zw, a.zw), wb), std.mul(std.sub(c.zw, a.zw), wc)), 1 / area)
        );
        const color = sample(id.z, uv);
        if (color.w >= 0.5 / 255) {
          result = std.unpack4x8unorm(std.pack4x8unorm(std.add(color, std.mul(result, 1 - color.w))));
        }
      }
    }
  }
  layout.$.output[index] = std.pack4x8unorm(result);
});

import { d, std, tgpu, type TgpuRoot } from 'typegpu';
import { TILE_SIZE } from '../brush';
import type { Camera, ViewSize } from '../camera';
import { PAGE_SIDE, type VirtualPage } from '../virtualPages';
import { createFloatingPages, type FloatingView } from './floatingPages';
import { transmittanceBlend } from './tileTextures';

/**
 * Display-only pixels lifted off a layer and shown moved, such as a transform in progress. The renderer draws them
 * into their layer's pixels before the layer is blended, so they take the layer's opacity, blend mode and clipping:
 * first the lifted pixels are cut out where they were, then drawn through `matrix`. The document is unchanged; the
 * edit that lifted them commits the result itself. With `copy` they are not lifted: the layer keeps its pixels, and only
 * the moved ones are drawn over them.
 */
export type FloatingPixels = {
  layerId: string;
  /** Where the pixels were lifted from, in document pixels; right and bottom are exclusive. */
  bounds: { left: number; top: number; right: number; bottom: number };
  /**
   * Projective transform `[a, b, c, d, e, f, g, h, i]` of document points, row by row, mapping `(x, y)` to
   * `((a x + b y + c) / w, (d x + e y + f) / w)` with `w = g x + h y + i`, from where the pixels were lifted to where
   * they are shown; `w` must stay positive over the lifted bounds. Perspective is interpolated correctly.
   */
  matrix: readonly [number, number, number, number, number, number, number, number, number];
  /**
   * A warp that replaces `matrix`: the control points of an `n` × `n` grid of bicubic Bézier patches sharing their
   * edges, `3n + 1` per side, row by row from the top-left, as `[x0, y0, x1, y1, …]` in document pixels; `n` is 1 to
   * {@link maxWarpCells}. The grid maps the lifted bounds onto a curved surface; control points evenly spaced over the
   * bounds leave the pixels in place. The preview draws it as a fine mesh; see `warpMesh`.
   */
  warp?: readonly number[];
  /** `smooth` filters the pixels using downsampled pages when minified; `pixels` takes the nearest pixel. */
  interpolation: 'smooth' | 'pixels';
  /** The pixels are a copy of what the layer goes on showing, so nothing is cut out of it. */
  copy?: true;
} & (
  | {
      /** Immutable raw or packed premultiplied RGBA8 tiles keyed by column,row. Missing tiles are transparent. */
      tiles: Map<string, Uint8Array>;
      pixels?: never;
    }
  | {
      /** Contiguous premultiplied RGBA8 pixels of the bounds, row by row. */
      pixels: Uint8Array;
      tiles?: never;
    }
);

/** Cuts and places the lifted pixels with two instanced draws sharing one bounded atlas of visible pages. */
export function createFloatingPixels(root: TgpuRoot, damage: (keys: readonly string[] | 'all') => void) {
  const cut = root.createRenderPipeline({
    attribs: pageLayout.attrib,
    vertex: floatingVertex,
    fragment: floatingCut,
    // Keeps the destination where the lifted pixels were transparent and clears it where they were not.
    targets: { format: 'rgba8unorm', blend: transmittanceBlend }
  });
  const draw = root.createRenderPipeline({
    attribs: pageLayout.attrib,
    vertex: floatingVertex,
    fragment: floatingDraw,
    targets: {
      format: 'rgba8unorm',
      blend: {
        color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
      }
    }
  });
  // A page's grid changes with the warp mode or level of detail, not the position of its handles.
  const indices = root.device.createBuffer({
    size: 6 * (16 * maxWarpCells) ** 2 * Uint16Array.BYTES_PER_ELEMENT,
    usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST
  });
  let indexedGrid = 0;
  const samplers = {
    smooth: root.createSampler({ minFilter: 'linear', magFilter: 'linear' }),
    pixels: root.createSampler({ minFilter: 'nearest', magFilter: 'nearest' })
  };
  // The cut and the draw pass of one frame need their own uniforms, since both are submitted together.
  const uniforms = {
    cut: root.createBuffer(floatingUniform).$usage('uniform'),
    draw: root.createBuffer(floatingUniform).$usage('uniform')
  };
  let shown: (FloatingPixels & { resources: ReturnType<typeof createAtlas> }) | undefined;

  return {
    /** Layer whose pixels float, if any. */
    layerId: () => shown?.layerId,

    /** Shows `floating`, replacing any shown before, or hides floating pixels for `undefined`. Uploads pages on demand. */
    set(floating: FloatingPixels | undefined) {
      if (shown) {
        damage(area(shown));
        shown.resources.destroy();
        shown = undefined;
      }

      if (floating) {
        shown = { ...floating, resources: createAtlas(floating) };
        damage(area(shown));
      }
    },

    /** Reuses resident pages when moving pixels; a `warp` replaces the matrix until a move without one. */
    move(
      matrix: FloatingPixels['matrix'],
      interpolation: FloatingPixels['interpolation'],
      warp?: FloatingPixels['warp']
    ) {
      if (!shown) {
        return;
      }

      damage(area(shown));
      shown.matrix = matrix;
      shown.interpolation = interpolation;
      shown.warp = warp;
      damage(area(shown));
    },

    /**
     * Encodes the cut and the draw into `target`, the 8-bit premultiplied pixels of the floating layer, within
     * `region` of a `width` × `height` view showing `camera`.
     */
    async render(
      encoder: GPUCommandEncoder,
      target: GPUTextureView,
      region: { x: number; y: number; width: number; height: number },
      camera: Camera,
      size: ViewSize,
      view: FloatingView,
      scale: number
    ) {
      if (!shown) {
        return;
      }

      const current = shown;
      const { bounds, matrix, warp, resources } = current;
      const {
        cut: lifted,
        draw: placed,
        slots
      } = await resources.pages.prepare(current, view, scale * camera.zoom, resources.upload);
      const removed = current.copy ? [] : lifted;
      if (shown !== current || (!removed.length && !placed.length)) {
        return;
      }

      const width = bounds.right - bounds.left;
      const height = bounds.bottom - bounds.top;
      const grid =
        warp && placed.length
          ? Math.max(
              1,
              Math.ceil(warpMesh(warp) * Math.min(1, (TILE_SIZE * 2 ** placed[0]!.level) / Math.min(width, height)))
            )
          : 1;
      if (indexedGrid !== grid) {
        root.device.queue.writeBuffer(indices, 0, meshIndices(grid));
        indexedGrid = grid;
      }
      uniforms.cut.write(uniform(identity, undefined, camera, size, 1));
      uniforms.draw.write(uniform(matrix, warp, camera, size, grid));
      let offset = 0;
      for (const page of removed) {
        writePage(resources.data, offset, page, slots.get(page)!, bounds, identity, camera);
        offset += pageFloats;
      }
      for (const page of placed) {
        writePage(resources.data, offset, page, slots.get(page)!, bounds, matrix, camera);
        offset += pageFloats;
      }
      root.device.queue.writeBuffer(root.unwrap(resources.instances), 0, resources.data, 0, offset);

      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target, loadOp: 'load', storeOp: 'store' }] });
      pass.setScissorRect(region.x, region.y, region.width, region.height);
      if (removed.length) {
        cut
          .with(pass)
          .with(resources.cut)
          .with(pageLayout, resources.instances)
          .withIndexBuffer(indices, 'uint16')
          .drawIndexed(6, removed.length);
      }
      if (placed.length) {
        draw
          .with(pass)
          .with(resources[current.interpolation])
          .with(pageLayout, resources.instances)
          .withIndexBuffer(indices, 'uint16')
          .drawIndexed(6 * grid ** 2, placed.length, 0, 0, removed.length);
      }
      pass.end();
    },

    /** GPU memory of the shown pixels. */
    bytes: () => shown?.resources.bytes ?? 0,

    destroy() {
      shown?.resources.destroy();
      shown = undefined;
      indices.destroy();
      uniforms.cut.destroy();
      uniforms.draw.destroy();
    }
  };

  function createAtlas(floating: FloatingPixels) {
    const pages = createFloatingPages(floating, Math.min(root.device.limits.maxTextureArrayLayers, 256));
    const texture = root
      .createTexture({ size: [PAGE_SIDE, PAGE_SIDE, pages.capacity], format: 'rgba8unorm' })
      .$usage('sampled');
    const image = texture.createView(d.texture2dArray());
    const instances = root.createBuffer(d.arrayOf(pageInstance, pages.capacity)).$usage('vertex');
    const group = (sampler: keyof typeof samplers, buffer: keyof typeof uniforms) =>
      root.createBindGroup(floatingLayout, { transform: uniforms[buffer], image, sampler: samplers[sampler] });

    return {
      pages,
      instances,
      data: new Float32Array(pageFloats * pages.capacity),
      cut: group('pixels', 'cut'),
      smooth: group('smooth', 'draw'),
      pixels: group('pixels', 'draw'),
      upload(slot: number, pixels: Uint8Array<ArrayBuffer>) {
        root.device.queue.writeTexture(
          { texture: root.unwrap(texture), origin: [0, 0, slot] },
          pixels,
          { bytesPerRow: PAGE_SIDE * 4 },
          [PAGE_SIDE, PAGE_SIDE]
        );
      },
      bytes: pages.capacity * (PAGE_SIDE ** 2 * 4 + pageFloats * 4),
      destroy() {
        pages.destroy();
        texture.destroy();
        instances.destroy();
      }
    };
  }
}

/**
 * Pack grid coordinates directly into each index. Adjacent cells reuse transformed vertices, and
 * decoding never divides the vertex number by a non-power-of-two grid size on mobile GPUs.
 * The first six indices also describe the unit quad used to cut the lifted pixels.
 */
function meshIndices(grid: number) {
  const indices = new Uint16Array(6 * grid ** 2);
  let offset = 0;
  for (let y = 0; y < grid; y++) {
    for (let x = 0; x < grid; x++) {
      const a = y * vertexStride + x;
      const b = a + vertexStride;
      indices.set([a, a + 1, b, b, a + 1, b + 1], offset);
      offset += 6;
    }
  }
  return indices;
}

const vertexStride = 128;

const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1] as const;

/** Project the page origin in double precision so two marks far apart retain single-pixel positioning. */
function writePage(
  data: Float32Array,
  at: number,
  page: VirtualPage,
  slot: number,
  bounds: FloatingPixels['bounds'],
  matrix: FloatingPixels['matrix'],
  camera: Camera
) {
  const step = 2 ** page.level;
  const span = TILE_SIZE * step;
  const x = page.x * span,
    y = page.y * span;
  const left = Math.max(x, bounds.left),
    top = Math.max(y, bounds.top);
  const right = Math.min(x + span, bounds.right),
    bottom = Math.min(y + span, bounds.bottom);
  const width = bounds.right - bounds.left,
    height = bounds.bottom - bounds.top;
  const [a, b, c, d, e, f, g, h, i] = matrix;
  const w = g * left + h * top + i;
  data.set(
    [
      a * left + b * top + c - camera.x * w,
      d * left + e * top + f - camera.y * w,
      w,
      slot,
      (left - bounds.left) / width,
      (top - bounds.top) / height,
      (right - bounds.left) / width,
      (bottom - bounds.top) / height,
      (left - x) / step + 1,
      (top - y) / step + 1,
      (right - left) / step,
      (bottom - top) / step,
      right - left,
      bottom - top
    ],
    at
  );
}

/** The renderer's floating pixels. */
export type FloatingPixelsState = ReturnType<typeof createFloatingPixels>;

/**
 * Tiles under the lifted pixels and under where they are shown; too many invalidate the whole view instead. A warp
 * lies within its control points.
 */
function area({ bounds, matrix, warp }: FloatingPixels): readonly string[] | 'all' {
  const [a, b, c, d, e, f, g, h, i] = matrix;
  const corners = warp
    ? Array.from({ length: warp.length / 2 }, (_, index) => [warp[index * 2]!, warp[index * 2 + 1]!] as const)
    : [
        [bounds.left, bounds.top],
        [bounds.right, bounds.top],
        [bounds.left, bounds.bottom],
        [bounds.right, bounds.bottom]
      ].map(([x, y]) => {
        const w = g * x! + h * y! + i;
        return [(a * x! + b * y! + c) / w, (d * x! + e * y! + f) / w] as const;
      });
  const shownAt = {
    left: Math.min(...corners.map(([x]) => x)),
    top: Math.min(...corners.map(([, y]) => y)),
    right: Math.max(...corners.map(([x]) => x)),
    bottom: Math.max(...corners.map(([, y]) => y))
  };
  if (tileCount(bounds) + tileCount(shownAt) > maxDamageTiles) {
    return 'all';
  }

  return [...tileKeys(bounds), ...tileKeys(shownAt)];
}

/** Number of document tiles overlapping `bounds`. */
function tileCount(bounds: FloatingPixels['bounds']) {
  return (
    (Math.ceil(bounds.right / TILE_SIZE) - Math.floor(bounds.left / TILE_SIZE)) *
    (Math.ceil(bounds.bottom / TILE_SIZE) - Math.floor(bounds.top / TILE_SIZE))
  );
}

/** Keys of the document tiles overlapping `bounds`. */
function tileKeys(bounds: FloatingPixels['bounds']): string[] {
  const keys: string[] = [];
  for (let y = Math.floor(bounds.top / TILE_SIZE); y < Math.ceil(bounds.bottom / TILE_SIZE); y++) {
    for (let x = Math.floor(bounds.left / TILE_SIZE); x < Math.ceil(bounds.right / TILE_SIZE); x++) {
      keys.push(`${x},${y}`);
    }
  }

  return keys;
}

/** Marking more tiles than this redraws the whole view, which costs no more. */
const maxDamageTiles = 1024;

/** Most patches per side of a warp. */
export const maxWarpCells = 4;

/**
 * Rows and columns of the mesh a warp is drawn with: 32 for one patch, 16 per patch for more, so the straight edges
 * of its triangles stay within a fraction of a pixel of the curves for warps of ordinary size.
 */
export function warpMesh(warp: readonly number[]) {
  const cells = warpCells(warp);
  return cells === 1 ? 32 : 16 * cells;
}

/** Patches per side of a warp's control points. */
function warpCells(warp: readonly number[]) {
  return Math.round((Math.sqrt(warp.length / 2) - 1) / 3);
}

/** Projective increments and warp control points relative to the camera. */
function uniform(
  matrix: FloatingPixels['matrix'],
  warp: FloatingPixels['warp'],
  camera: Camera,
  size: ViewSize,
  grid: number
) {
  const [a, b, , d2, e, , g, h] = matrix;
  const points = Array.from({ length: maxWarpPairs }, (_, index) => {
    const at = (k: number) => (warp?.[index * 4 + k] ?? 0) - (k % 2 ? camera.y : camera.x);
    return d.vec4f(at(0), at(1), at(2), at(3));
  });
  const cells = warp ? warpCells(warp) : 1;
  return {
    points,
    grid,
    warped: warp ? 1 : 0,
    cells,
    side: 3 * cells + 1,
    rowX: d.vec2f(a - camera.x * g, b - camera.x * h),
    rowY: d.vec2f(d2 - camera.y * g, e - camera.y * h),
    rowW: d.vec2f(g, h),
    size: d.vec2f(size.width, size.height),
    zoom: camera.zoom,
    angle: camera.angle,
    mirror: camera.mirrored ? -1 : 1,
    padding: 0
  };
}

/** Vectors holding the most control points a warp has, two per vector. */
const maxWarpPairs = Math.ceil((3 * maxWarpCells + 1) ** 2 / 2);

const floatingUniform = d.struct({
  /** A warp's control points relative to the camera, two per vector, row by row. */
  points: d.arrayOf(d.vec4f, maxWarpPairs),
  /** Cells per side of the drawn mesh: 1 for a quad, `warpMesh` for a warp. */
  grid: d.f32,
  /** 1 when the points place the pixels instead of the rows. */
  warped: d.f32,
  /** The warp's patches per side and control points per side. */
  cells: d.f32,
  side: d.f32,
  rowX: d.vec2f,
  rowY: d.vec2f,
  rowW: d.vec2f,
  size: d.vec2f,
  zoom: d.f32,
  angle: d.f32,
  mirror: d.f32,
  padding: d.f32
});

const floatingLayout = tgpu.bindGroupLayout({
  transform: { uniform: floatingUniform },
  image: { texture: d.texture2dArray() },
  sampler: { sampler: 'filtering' }
});

// Shader helpers come before the shaders that call them: TypeGPU reads their definitions when the shaders are created.

/**
 * The point of the warp at `uv`: the patch under it is found, then each of its rows of control points is blended
 * along u and the rows along v.
 */
const bezierPatch = tgpu.fn(
  [d.vec2f],
  d.vec2f
)((uv) => {
  'use gpu';
  const transform = floatingLayout.$.transform;
  const scaled = std.mul(uv, transform.cells);
  const cell = std.min(std.floor(scaled), d.vec2f(transform.cells - 1));
  const local = std.sub(scaled, cell);
  const u = bernstein(local.x);
  const v = bernstein(local.y);
  const side = d.u32(transform.side);
  const first = d.u32(cell.y) * 3 * side + d.u32(cell.x) * 3;
  return std.add(
    std.add(std.mul(patchRow(first, u), v.x), std.mul(patchRow(first + side, u), v.y)),
    std.add(std.mul(patchRow(first + 2 * side, u), v.z), std.mul(patchRow(first + 3 * side, u), v.w))
  );
});

/** Four consecutive control points from `first`, blended with the weights `w`. */
const patchRow = tgpu.fn(
  [d.u32, d.vec4f],
  d.vec2f
)((first, w) => {
  'use gpu';
  return std.add(
    std.add(std.mul(controlPoint(first), w.x), std.mul(controlPoint(first + 1), w.y)),
    std.add(std.mul(controlPoint(first + 2), w.z), std.mul(controlPoint(first + 3), w.w))
  );
});

/** Control point `k` of the warp: half of a vector, xy for even `k` and zw for odd. */
const controlPoint = tgpu.fn(
  [d.u32],
  d.vec2f
)((k) => {
  'use gpu';
  // Integer division would be done in floats; halve by flooring instead.
  const pair = floatingLayout.$.transform.points[d.u32(std.floor(d.f32(k) * 0.5))]!;
  return std.select(pair.xy, pair.zw, k % 2 === 1);
});

/** The four cubic Bernstein weights at `t`. */
const bernstein = tgpu.fn(
  [d.f32],
  d.vec4f
)((t) => {
  'use gpu';
  const s = 1 - t;
  return d.vec4f(s * s * s, 3 * t * s * s, 3 * t * t * s, t * t * t);
});

const pageInstance = d.struct({ origin: d.vec4f, crop: d.vec4f, texels: d.vec4f, extent: d.vec2f, padding: d.vec2f });
const pageFloats = d.sizeOf(pageInstance) / 4;
const pageLayout = tgpu.vertexLayout(d.arrayOf(pageInstance), 'instance');
const varyings = { texel: d.vec2f, slot: d.interpolate('flat', d.u32) };

/** Project each clipped page or evaluate its subregion of the shared Bézier surface. */
const floatingVertex = tgpu.vertexFn({
  in: { index: d.builtin.vertexIndex, ...pageInstance.propTypes },
  out: { position: d.builtin.position, ...varyings }
})((input) => {
  'use gpu';
  const transform = floatingLayout.$.transform;
  const uv = std.div(
    d.vec2f(d.f32(input.index & (vertexStride - 1)), std.floor(d.f32(input.index) / vertexStride)),
    transform.grid
  );
  const delta = std.mul(uv, input.extent);
  let w = d.f32(1);
  let p = d.vec2f();
  if (transform.warped > 0) {
    p = bezierPatch(std.mix(input.crop.xy, input.crop.zw, uv));
  } else {
    w = input.origin.z + std.dot(transform.rowW, delta);
    p = std.div(std.add(input.origin.xy, d.vec2f(std.dot(transform.rowX, delta), std.dot(transform.rowY, delta))), w);
  }
  const x = p.x * transform.mirror;
  const c = std.cos(transform.angle);
  const s = std.sin(transform.angle);
  const screen = std.mul(d.vec2f(x * c - p.y * s, x * s + p.y * c), transform.zoom);
  return {
    position: d.vec4f(((screen.x * 2) / transform.size.x) * w, ((-screen.y * 2) / transform.size.y) * w, 0, w),
    texel: std.add(input.texels.xy, std.mul(uv, input.texels.zw)),
    slot: d.u32(input.origin.w)
  };
});

/** Clear only lifted pixels, before drawing any moved pages. */
const floatingCut = tgpu.fragmentFn({ in: varyings, out: d.vec4f })((input) => {
  'use gpu';
  const alpha = std.textureLoad(floatingLayout.$.image, d.vec2i(input.texel), d.i32(input.slot), 0).w;
  return std.select(d.vec4f(0), d.vec4f(1), alpha > 0);
});

/** Samples the page including its one-pixel gutter, so filtering crosses tile boundaries. */
const floatingDraw = tgpu.fragmentFn({ in: varyings, out: d.vec4f })((input) => {
  'use gpu';
  return std.textureSampleLevel(
    floatingLayout.$.image,
    floatingLayout.$.sampler,
    std.div(input.texel, PAGE_SIDE),
    d.i32(input.slot),
    0
  );
});

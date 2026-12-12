import type { commandBatch } from '@app-game/paint-gpu/commandBatch';
import { commandSlots } from '@app-game/paint-gpu/commandSlots';
import { type TgpuRoot, type TgpuTexture } from 'typegpu';
import { TILE_SIZE } from '../brush';
import { unpackTile, type TileData } from '../tilePixels';
import { viewLayout } from './shaders';
import type { createTileMipmaps } from './tileMipmaps';

/** Keeps committed display pixels independent of brush scratch residency, bounded to 96 MiB.
 * Reduced textures retain the mip levels required at the current screen scale. CPU snapshots stay full resolution.
 * Entries are RGBA8 tiles, or one-channel `r8unorm` ones for a mask's coverage (see `maskPlane`), a quarter the size.
 */
export function createDisplayCache(
  root: TgpuRoot,
  sampler: ReturnType<TgpuRoot['createSampler']>,
  generateMipmaps?: ReturnType<typeof createTileMipmaps>
) {
  const entries = new Map<string, ReturnType<typeof createEntry>>();
  let bytes = 0;
  // Charge the requested mip chain even for single-texel fills so camera buffers and bindings stay bounded.
  let reserved = 0;
  /** Full mip chains that reduced entries are generated in, by format. */
  const scratch: Partial<Record<DisplayFormat, ReturnType<typeof texture>>> = {};
  // Queue uploads precede encoded mip passes. Reusing an upload texture requires submitting its reader first.
  const reserveUpload = commandSlots(4);
  let atlas: ReturnType<typeof texture> | undefined;
  let atlasMip = 0;

  function retain(id: string, entry: ReturnType<typeof createEntry>) {
    entries.set(id, entry);
    bytes += entry.bytes;
    reserved += entry.reserved;
    return entry;
  }

  const remove = (id: string, beforeInvalidate?: () => void) => {
    const entry = entries.get(id);
    if (!entry) return;
    beforeInvalidate?.();
    bytes -= entry.bytes;
    reserved -= entry.reserved;
    entry.texture.destroy();
    entry.camera.destroy();
    entries.delete(id);
  };
  const find = (id: string, version: TileData, scale: number, beforeInvalidate?: (source: TgpuTexture) => void) => {
    const entry = entries.get(id);
    const level = Math.max(0, Math.min(8, Math.floor(-Math.log2(scale))));
    if (!entry) return undefined;
    if (entry.version !== version || entry.level > level) {
      beforeInvalidate?.(entry.texture);
      remove(id);
      return undefined;
    }
    entries.delete(id);
    entries.set(id, entry);
    return entry;
  };
  return {
    /** Tests immutable source identity before loading pixels from IndexedDB.
     * beforeInvalidate receives the texture before destruction, so callers can submit its encoded readers.
     */
    find,
    /** Reuses immutable snapshots; zooming in replaces a coarse entry before drawing it.
     * Reduced entries include the current view's mip levels. Further minification extends them on demand.
     * beforeInvalidate runs before replacement/eviction; uploading a fresh texture does not invalidate readers.
     */
    get(
      id: string,
      pixels: Uint8Array,
      scale: number,
      version: TileData = pixels,
      beforeInvalidate?: (source: TgpuTexture) => void,
      /** `r8unorm` takes `pixels` as one byte per pixel, a mask's coverage. */
      format: DisplayFormat = 'rgba8unorm',
      /** Borrow the current display batch until its next flush. Frames must be submitted in order. */
      frame?: ReturnType<typeof commandBatch>
    ) {
      const level = Math.max(0, Math.min(8, Math.floor(-Math.log2(scale))));
      let entry = find(id, version, scale, beforeInvalidate);
      if (entry) return entry;
      const required = entryBytes(level, format);
      while (reserved + required > DISPLAY_BYTES && entries.size) {
        const id = entries.keys().next().value!;
        beforeInvalidate?.(entries.get(id)!.texture);
        remove(id);
      }
      const reduce = format === 'rgba8unorm' ? generateMipmaps : undefined;
      const solid = level > 0 && !!reduce && isUniformRgba(pixels);
      entry = createEntry(root, sampler, version, level, format, solid);
      if (solid) {
        // The entire filtered chain of a constant tile is the same premultiplied texel.
        root.device.queue.writeTexture(
          { texture: root.unwrap(entry.texture) },
          pixels.subarray(0, 4) as Uint8Array<ArrayBuffer>,
          {},
          [1, 1]
        );
        return retain(id, entry);
      }

      const batch = reduce && frame;
      let upload = entry.texture;
      const slot = level > 0 && batch ? reserveUpload(batch) : 0;
      const x = (slot % 2) * TILE_SIZE;
      const y = Math.floor(slot / 2) * TILE_SIZE;
      if (level > 0) {
        upload = batch
          ? (atlas ??= texture(root, 0, format, 2))
          : (scratch[format] ??= texture(root, 0, format));
      }
      root.device.queue.writeTexture(
        { texture: root.unwrap(upload), origin: [x, y] },
        format === 'r8unorm' ? (pixels as Uint8Array<ArrayBuffer>) : unpackTile(pixels),
        { bytesPerRow: TILE_SIZE * bytesPerPixel[format] },
        [TILE_SIZE, TILE_SIZE]
      );
      if (level > 0) {
        // Keep the trilinear neighbours in the shared reduction pass. Later zoom changes
        // can extend the chain from the last copied level without reloading the tile.
        const last = reduce ? Math.min(8, level + 2) : 8;
        const encoder = batch?.encoder() ?? root.device.createCommandEncoder();
        if (reduce) {
          // All four queue uploads precede submission. Halving the 2×2 atlas keeps tile edges
          // aligned down to one texel each. Later slots can request a different mip range.
          const base = slot === 0 ? 0 : atlasMip;
          if (last > base) {
            reduce(upload, base, last, encoder);
            if (batch) {
              atlasMip = last;
            }
          }
        } else {
          upload.generateMipmaps();
        }

        for (let mip = level; mip <= last; mip++) {
          encoder.copyTextureToTexture(
            { texture: root.unwrap(upload), mipLevel: mip, origin: [x >> mip, y >> mip] },
            { texture: root.unwrap(entry.texture), mipLevel: mip - level },
            [TILE_SIZE >> mip, TILE_SIZE >> mip]
          );
        }

        entry.mipLevelReady = last - level;
        if (!batch) {
          root.device.queue.submit([encoder.finish()]);
        }
      }
      return retain(id, entry);
    },
    /** Invalidates an entry, submitting borrowed readers before destroying its texture when requested. */
    remove,
    /** Invalidates every entry whose id matches, for example all tiles of a deleted layer. Readers must be submitted. */
    removeWhere(matches: (id: string) => boolean) {
      for (const id of [...entries.keys()]) {
        if (matches(id)) {
          remove(id);
        }
      }
    },
    stats: () => ({
      tiles: entries.size,
      bytes: bytes +
        (atlas ? 4 * entryBytes(0, 'rgba8unorm') : 0) +
        (scratch.rgba8unorm ? entryBytes(0, 'rgba8unorm') : 0) +
        (scratch.r8unorm ? entryBytes(0, 'r8unorm') : 0)
    }),
    clear() {
      for (const id of entries.keys()) remove(id);
    },
    destroy() {
      for (const id of entries.keys()) remove(id);
      atlas?.destroy();
      atlas = undefined;
      scratch.rgba8unorm?.destroy();
      scratch.r8unorm?.destroy();
      scratch.rgba8unorm = scratch.r8unorm = undefined;
    }
  };
}

/** Formats of display-cache textures: RGBA8 pixels, or one channel of mask coverage. */
export type DisplayFormat = 'rgba8unorm' | 'r8unorm';

const bytesPerPixel: Record<DisplayFormat, number> = { rgba8unorm: 4, r8unorm: 1 };

/** Bytes of an entry reduced by `level`, with its mip chain. */
function entryBytes(level: number, format: DisplayFormat) {
  const side = TILE_SIZE >> level;
  return ((side * side * 4 - 1) / 3) * bytesPerPixel[format];
}

function createEntry(
  root: TgpuRoot,
  sampler: ReturnType<TgpuRoot['createSampler']>,
  version: TileData,
  level: number,
  format: DisplayFormat,
  solid: boolean
) {
  // Keep the requested level for promotion and cache admission. Pickup requires a full-size texture.
  const image = texture(root, solid ? 8 : level, format);
  const camera = root.createBuffer(viewLayout.entries.view.uniform).$usage('uniform');
  return {
    texture: image,
    camera,
    viewGroup: root.createBindGroup(viewLayout, { view: camera, image, sampler }),
    version,
    level,
    bytes: entryBytes(solid ? 8 : level, format),
    reserved: entryBytes(level, format),
    mipLevelReady: 0
  };
}

function texture(root: TgpuRoot, level: number, format: DisplayFormat, tiles = 1) {
  return root
    .createTexture({ size: [(TILE_SIZE >> level) * tiles, (TILE_SIZE >> level) * tiles], format, mipLevelCount: 9 - level })
    .$usage('sampled', 'render');
}
const DISPLAY_BYTES = 96 * 1024 * 1024;

/** Check every packed RGBA word. Unaligned and compressed sources use the regular unpack and reduction path. */
function isUniformRgba(pixels: Uint8Array) {
  if (pixels.byteLength !== TILE_SIZE * TILE_SIZE * 4 || pixels.byteOffset % 4 !== 0) {
    return false;
  }

  const words = new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.byteLength / 4);
  const first = words[0];
  for (let i = 1; i < words.length; i++) {
    if (words[i] !== first) {
      return false;
    }
  }

  return true;
}

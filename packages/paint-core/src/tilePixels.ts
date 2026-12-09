import { TILE_SIZE } from './brush';

/** Parses a document tile key into column and row. */
export function tileCoordinates(key: string): [number, number] {
  const [x, y] = key.split(',').map(Number);
  return [x!, y!];
}

/** Losslessly stores runs of empty RGBA pixels. Dense tiles keep their original bytes.
 * Packed tiles are shorter than TILE_BYTES; GPU uploads always use unpackTile().
 * Tiles are immutable, so packing an array this module already produced returns it without scanning again.
 */
export function packTile(pixels: Uint8Array): Uint8Array {
  if (pixels.byteLength !== TILE_BYTES || packedTiles.has(pixels)) return pixels;
  const packed = encodeTile(pixels);
  packedTiles.add(packed);
  return packed;
}

/**
 * Packs a borrowed full tile view, such as a mapped GPU staging buffer, into memory the caller owns.
 * Dense tiles are copied; the result is recognized by later packTile calls without another scan.
 */
export function packTileCopy(view: Uint8Array): Uint8Array {
  const packed = view.byteLength === TILE_BYTES ? encodeTile(view) : view;
  const owned = packed === view ? view.slice() : packed;
  packedTiles.add(owned);
  return owned;
}

/**
 * Whether any pixel of a raw or packed tile has nonzero alpha, without expanding packed runs.
 * Throws for unloaded references and malformed packets.
 */
export function tileHasAlpha(pixels: TileData): boolean {
  if (!(pixels instanceof Uint8Array)) throw new Error('Load this tile from storage before decoding it.');
  if (pixels.byteLength === TILE_BYTES) return rawHasAlpha(pixels);
  if (pixels.byteLength < 8 || pixels.byteLength % 4) throw new Error('Invalid packed tile length.');
  const source = new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  if (source.getUint32(0, true) !== MAGIC) throw new Error('Invalid packed tile header.');
  let read = 4;
  while (read < pixels.byteLength) {
    const packet = source.getUint32(read, true);
    read += 4;
    const length = (packet & 0x7fffffff) * 4;
    if (!length || read + (packet & 0x80000000 ? 0 : length) > pixels.byteLength) throw new Error('Invalid packed tile run.');
    if (packet & 0x80000000) continue;
    if (rawHasAlpha(pixels.subarray(read, read + length))) return true;
    read += length;
  }
  return false;
}

/** Scans RGBA bytes for any nonzero alpha channel. */
function rawHasAlpha(pixels: Uint8Array) {
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) return true;
  return false;
}

/** Arrays produced by packTile/packTileCopy; immutable, so they never need packing again. */
const packedTiles = new WeakSet<Uint8Array>();

/** Run-length encodes a full tile; returns the input unchanged when packing would not save space. */
function encodeTile(pixels: Uint8Array): Uint8Array {
  const aligned = pixels.byteOffset % 4 ? pixels.slice() : pixels;
  const source = new Uint32Array(aligned.buffer, aligned.byteOffset, aligned.byteLength / 4);
  // Record run lengths before allocating pixels. Readback often contains wholly
  // empty or dense tiles; neither needs a temporary 256 KiB encoding buffer.
  const runs: number[] = [];
  let read = 0,
    size = 4;
  while (read < TILE_BYTES && runs.length < 1024) {
    const start = read;
    const empty = source[read / 4] === 0;
    read = scanRun(source, read / 4, empty) * 4;
    const length = read - start;
    size += 4 + (empty ? 0 : length);
    if (size >= TILE_BYTES) return pixels;
    runs.push(empty ? -length : length);
  }
  // Stop collecting metadata for highly fragmented tiles. Encoding the rest
  // directly keeps their many tiny runs from growing an unbounded JS array.
  const output = new Uint8Array(read === TILE_BYTES ? size : TILE_BYTES);
  const target = new DataView(output.buffer);
  target.setUint32(0, MAGIC, true);
  read = 0;
  let write = 4;
  for (const run of runs) {
    const length = Math.abs(run);
    target.setUint32(write, (length / 4) | (run < 0 ? 0x80000000 : 0), true);
    write += 4;
    if (run > 0) {
      output.set(pixels.subarray(read, read + length), write);
      write += length;
    }
    read += length;
  }
  while (read < TILE_BYTES) {
    const start = read;
    const empty = source[read / 4] === 0;
    read = scanRun(source, read / 4, empty) * 4;
    const length = read - start;
    if (write + 4 + (empty ? 0 : length) >= TILE_BYTES) return pixels;
    target.setUint32(write, (length / 4) | (empty ? 0x80000000 : 0), true);
    write += 4;
    if (!empty) {
      output.set(pixels.subarray(start, read), write);
      write += length;
    }
  }
  return write === output.length ? output : output.slice(0, write);
}

/** Skips empty space eight pixels at a time; preserves the existing byte packet format. */
function scanRun(source: Uint32Array, start: number, empty: boolean): number {
  let end = start;
  if (empty) {
    while (end + 8 <= source.length &&
      (source[end]! | source[end + 1]! | source[end + 2]! | source[end + 3]! |
       source[end + 4]! | source[end + 5]! | source[end + 6]! | source[end + 7]!) === 0) end += 8;
    while (end < source.length && source[end] === 0) end++;
  } else while (end < source.length && source[end] !== 0) end++;
  return end;
}

/** Recognizes the complete all-zero packet without decoding it. Raw pixels and unloaded
 * references return false; false means unknown, not necessarily nonempty. Validates both words.
 */
export function isEmptyPackedTile(pixels: TileData | undefined): boolean {
  if (!(pixels instanceof Uint8Array) || pixels.byteLength !== 8) return false;
  const view = new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  return view.getUint32(0, true) === MAGIC && view.getUint32(4, true) === 0x80010000;
}

/** Expands a tile to exact RGBA8 bytes. Rejects malformed packets before any out-of-bounds write. */
export function unpackTile(pixels: TileData): Uint8Array<ArrayBuffer> {
  if (!(pixels instanceof Uint8Array)) throw new Error('Load this tile from storage before decoding it.');
  if (pixels.byteLength === TILE_BYTES) return pixels as Uint8Array<ArrayBuffer>;
  if (pixels.byteLength < 8 || pixels.byteLength > TILE_BYTES || pixels.byteLength % 4)
    throw new Error('Invalid packed tile length.');
  const source = new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  if (source.getUint32(0, true) !== MAGIC) throw new Error('Invalid packed tile header.');
  const output = new Uint8Array(TILE_BYTES);
  let read = 4,
    write = 0;
  while (read < pixels.byteLength) {
    const packet = source.getUint32(read, true);
    read += 4;
    const length = (packet & 0x7fffffff) * 4;
    if (!length || write + length > TILE_BYTES) throw new Error('Invalid packed tile run.');
    if (!(packet & 0x80000000)) {
      if (read + length > pixels.byteLength) throw new Error('Truncated packed tile.');
      output.set(pixels.subarray(read, read + length), write);
      read += length;
    }
    write += length;
  }
  if (write !== TILE_BYTES) throw new Error('Incomplete packed tile.');
  return output;
}

/**
 * The premultiplied RGBA of pixel `index` (row-major) of a raw or packed tile, without expanding the packed runs.
 * Rejects an unloaded reference and a malformed packet before the pixel.
 */
export function pixelAt(pixels: TileData, index: number): [number, number, number, number] {
  if (!(pixels instanceof Uint8Array)) {
    throw new Error('Load this tile from storage before decoding it.');
  }

  const target = index * 4;
  if (!Number.isInteger(index) || index < 0 || target >= TILE_BYTES) {
    throw new Error('The pixel is outside the tile.');
  }

  if (pixels.byteLength === TILE_BYTES) {
    return [pixels[target]!, pixels[target + 1]!, pixels[target + 2]!, pixels[target + 3]!];
  }

  if (pixels.byteLength < 8 || pixels.byteLength > TILE_BYTES || pixels.byteLength % 4) {
    throw new Error('Invalid packed tile length.');
  }

  const source = new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  if (source.getUint32(0, true) !== MAGIC) {
    throw new Error('Invalid packed tile header.');
  }

  let read = 4;
  let write = 0;
  while (read < pixels.byteLength) {
    const packet = source.getUint32(read, true);
    read += 4;
    const length = (packet & 0x7fffffff) * 4;
    if (!length || write + length > TILE_BYTES) {
      throw new Error('Invalid packed tile run.');
    }

    const empty = !!(packet & 0x80000000);
    if (!empty && read + length > pixels.byteLength) {
      throw new Error('Truncated packed tile.');
    }

    if (target < write + length) {
      if (empty) {
        return [0, 0, 0, 0];
      }

      const at = read + target - write;
      return [pixels[at]!, pixels[at + 1]!, pixels[at + 2]!, pixels[at + 3]!];
    }

    if (!empty) {
      read += length;
    }

    write += length;
  }

  throw new Error('Incomplete packed tile.');
}

/** Uncompressed bytes per 256×256 premultiplied RGBA8 tile. */
export const TILE_BYTES = TILE_SIZE * TILE_SIZE * 4;
const MAGIC = 0x31544c50;

/** Immutable packed pixels or an immutable version stored on disk. */
export type TileData = Uint8Array | TileReference;
/** Disk references never own a full pixel allocation; byteLength counts packed storage. */
export type TileReference = { storageId: string; byteLength: number };

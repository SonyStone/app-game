import { TILE_SIZE } from './brush';
import type { LayerTileHashes, PixelReadout, PixelRect } from './debugProtocol';
import type { DocumentNode } from './document';
import { tileCoordinates } from './gpu/tileTextures';
import { maskCoverage } from './layerMask';
import { toBase64 } from './storage';
import { documentHash, readLayerTileHashes } from './tileHash';
import { unpackTile, type TileData } from './tilePixels';

/** Hashes tree and plane content across sessions. The legacy probe has no active-target input. */
export async function debugDocumentHash(nodes: readonly DocumentNode[], linear: boolean, read: ReadTile) {
  return documentHash({ nodes, linearBlending: linear, activeId: null, maskTarget: false }, read);
}

/** Hashes canonical RGBA and stored mask coverage by plane ID and sorted tile key. Implicit tiles are omitted. */
export async function debugLayerTileHashes(nodes: readonly DocumentNode[], read: ReadTile): Promise<LayerTileHashes> {
  return readLayerTileHashes(nodes, read);
}

/** Reads premultiplied RGBA or stored mask coverage in document pixels, defaulting to the occupied pixel bounds. */
export async function debugLayerPixels(
  node: DocumentNode,
  target: 'pixels' | 'mask',
  read: ReadTile,
  rect?: PixelRect
): Promise<PixelReadout> {
  const mask = target === 'mask' ? node.mask : undefined;
  const tiles = target === 'mask' ? mask?.tiles : node.kind === 'group' ? undefined : node.tiles;
  if (!tiles) {
    throw new Error(`Layer "${node.id}" has no ${target} plane.`);
  }

  const channels = mask ? 1 : 4;
  const outside = mask?.outside ?? 0;
  const decode = async (tile: TileData) => {
    const bytes = await read(tile);
    return mask ? maskCoverage(bytes, outside) : unpackTile(bytes);
  };
  const area = rect ?? await planeBounds(tiles, decode, channels, outside);
  checkPixelRect(area);
  const data = new Uint8Array(area.width * area.height * channels).fill(outside);
  for (const [key, tile] of tiles) {
    const [column, row] = tileCoordinates(key);
    const x = column * TILE_SIZE;
    const y = row * TILE_SIZE;
    const left = Math.max(area.x, x);
    const right = Math.min(area.x + area.width, x + TILE_SIZE);
    const top = Math.max(area.y, y);
    const bottom = Math.min(area.y + area.height, y + TILE_SIZE);
    if (left >= right || top >= bottom) {
      continue;
    }

    const pixels = await decode(tile);
    for (let row = top; row < bottom; row++) {
      const start = ((row - y) * TILE_SIZE + left - x) * channels;
      const offset = ((row - area.y) * area.width + left - area.x) * channels;
      data.set(pixels.subarray(start, start + (right - left) * channels), offset);
    }
  }

  return pixelReadout(area, channels, data);
}

/** Packs pixels for return over the debug protocol, including their origin and count of covered pixels. */
export function pixelReadout(rect: PixelRect, channels: 4 | 1, bytes: Uint8Array | Uint8ClampedArray): PixelReadout {
  let nonZero = 0;
  for (let index = channels - 1; index < bytes.length; index += channels) {
    nonZero += Number(bytes[index] !== 0);
  }

  return { ...rect, channels, data: toBase64(bytes), nonZero };
}

/** Bounds memory and rejects fractional or unrepresentable pixel coordinates before readback. */
export function checkPixelRect({ x, y, width, height }: PixelRect) {
  if (![x, y, width, height, x + width, y + height].every(Number.isSafeInteger) || width < 0 || height < 0) {
    throw new Error('Pixel rectangles need safe integer coordinates and nonnegative dimensions.');
  }

  if (width * height > 16_777_216) {
    throw new Error('Pixel reads are limited to 16,777,216 pixels. Pass a smaller rectangle.');
  }
}

type ReadTile = (tile: TileData) => Promise<Uint8Array>;

async function planeBounds(
  tiles: Map<string, TileData>,
  decode: ReadTile,
  channels: 4 | 1,
  outside: number
): Promise<PixelRect> {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const [key, tile] of tiles) {
    const [x, y] = tileCoordinates(key);
    const bytes = await decode(tile);
    for (let index = 0; index < TILE_SIZE * TILE_SIZE; index++) {
      if (bytes[index * channels + channels - 1] !== outside) {
        const column = x * TILE_SIZE + index % TILE_SIZE;
        const row = y * TILE_SIZE + Math.floor(index / TILE_SIZE);
        left = Math.min(left, column);
        top = Math.min(top, row);
        right = Math.max(right, column);
        bottom = Math.max(bottom, row);
      }
    }
  }

  return left === Infinity
    ? { x: 0, y: 0, width: 0, height: 0 }
    : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

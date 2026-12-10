import { expect, it } from 'vitest';
import { debugDocumentHash, debugLayerPixels, debugLayerTileHashes } from './debugDocument';
import type { DocumentNode } from './document';
import { MASK_TILE_PIXELS, newMask, packMaskTile } from './layerMask';
import { compressTile, restoreTile } from './tileCodec';
import { documentHash } from './tileHash';
import { packTile, TILE_BYTES, type TileData } from './tilePixels';

it('hashes decoded planes independent of storage, sparse insertion order and random node identifiers', async () => {
  const rgba = new Uint8Array(TILE_BYTES);
  rgba.set([10, 20, 30, 255, 255, 0, 0, 0]);
  const canonical = rgba.slice();
  canonical[4] = 0;
  const mask = newMask('m');
  const coverage = new Uint8Array(MASK_TILE_PIXELS).fill(255);
  coverage[0] = 21;
  mask.tiles.set('0,0', packMaskTile(coverage));
  mask.tiles.set('1,0', packMaskTile(new Uint8Array(MASK_TILE_PIXELS).fill(255)));

  const layer = {
    id: 'r', kind: 'raster', parentId: 'g', name: 'Ink', visible: true, opacity: 0.6,
    blend: 'multiply', clipping: true, mask,
    tiles: new Map<string, TileData>([['1,0', rgba], ['0,0', rgba], ['2,0', new Uint8Array(TILE_BYTES)]])
  } satisfies DocumentNode;
  const group = { id: 'g', kind: 'group', name: 'Group', visible: true, opacity: 1, blend: 'pass-through' } as const;
  const nodes = [group, layer];
  const packed = packTile(canonical);
  const stored = await compressTile(packed);
  const paged = {
    ...layer, id: 'r-fresh', parentId: 'g-fresh',
    mask: { ...mask, id: 'm-fresh', tiles: new Map([['0,0', mask.tiles.get('0,0')!]]) },
    tiles: new Map<string, TileData>([['0,0', packed], ['1,0', { storageId: 'p', byteLength: packed.length }]])
  };
  const load = (tile: TileData) => tile instanceof Uint8Array ? Promise.resolve(tile) : restoreTile(stored);
  const hashes = await debugLayerTileHashes(nodes, load);
  expect(hashes).toEqual({
    r: { '0,0': referenceHash(canonical), '1,0': referenceHash(canonical) },
    m: { '0,0': referenceHash(coverage) }
  });
  const baseline = await debugDocumentHash(nodes, true, load);
  expect(baseline).toBe(documentHash({ nodes, linearBlending: true, activeId: null, maskTarget: false, version: 1 }));
  expect(await debugDocumentHash([{ ...group, id: 'g-fresh' }, paged], true, load)).toBe(baseline);
  expect(await debugDocumentHash(nodes, false, load)).not.toBe(baseline);
  expect(await debugDocumentHash([group, { ...layer, opacity: 0.5 }], true, load)).not.toBe(baseline);
  expect(await debugDocumentHash([group, { ...layer, parentId: undefined }], true, load)).not.toBe(baseline);
});

it('reads exact layer bounds and fills mask gaps with the stored outside coverage', async () => {
  const rgba = new Uint8Array(TILE_BYTES);
  rgba.set([10, 20, 30, 255], 254 * 4);
  const mask = newMask('m');
  const coverage = new Uint8Array(MASK_TILE_PIXELS).fill(255);
  coverage[0] = 21;
  mask.tiles.set('0,0', packMaskTile(coverage));
  const node = {
    id: 'r', name: 'Ink', visible: true, opacity: 1, blend: 'normal', mask,
    tiles: new Map([['-1,0', packTile(rgba)]])
  } satisfies DocumentNode;
  const read = async (tile: TileData) => {
    if (!(tile instanceof Uint8Array)) {
      throw new Error('Unexpected reference.');
    }

    return tile;
  };

  expect(await debugLayerPixels(node, 'pixels', read)).toEqual({
    x: -2, y: 0, width: 1, height: 1, channels: 4, data: 'ChQe/w==', nonZero: 1
  });
  const result = await debugLayerPixels(node, 'mask', read, { x: -1, y: 0, width: 2, height: 1 });
  expect(result).toMatchObject({ channels: 1, data: '/xU=', nonZero: 2 });
});

function referenceHash(bytes: Uint8Array) {
  let hash = 0xcbf29ce484222325n;
  for (const value of bytes) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(value)) * 0x100000001b3n);
  }

  return hash.toString(16).padStart(16, '0');
}

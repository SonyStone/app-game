import { expect, it, vi } from 'vitest';
import { createDocument, type DocumentNode, type Layer } from './document';
import { MASK_TILE_PIXELS, newMask, packMaskTile } from './layerMask';
import { documentHash, planeHash, tileHash, type DocumentHashState } from './tileHash';
import * as tilePixels from './tilePixels';
import { packTile, TILE_BYTES, type TileData } from './tilePixels';

it('hashes canonical RGBA and mask coverage independent of encoding or allocation', () => {
  const rgba = pixel(17);
  const dirty = rgba.slice();
  dirty[4] = 19;
  const hash = tileHash(rgba);
  expect(hash).toMatch(/^[a-f0-9]{16}$/);
  expect(tileHash(dirty)).toBe(hash);
  expect(tileHash(packTile(dirty))).toBe(hash);
  expect(tileHash(rgba.slice())).toBe(hash);

  const coverage = new Uint8Array(MASK_TILE_PIXELS).fill(17);
  coverage[1] = 91;
  expect(tileHash(packMaskTile(coverage), 255)).toBe(tileHash(coverage, 0));
});

it('rehashes only replacement tile bytes across commits, undo and redo', () => {
  const doc = createDocument();
  const id = doc.activeId;
  const commit = (key: string, value: number) => doc.commit([{
    layerId: id, key, before: doc.active.tiles.get(key), after: pixel(value)
  }]);
  commit('0,0', 1);
  commit('1,0', 2);
  const state = () => ({ nodes: doc.nodes, linearBlending: doc.linearBlending(), activeId: id, maskTarget: false });
  const unpack = vi.spyOn(tilePixels, 'unpackTile');
  try {
    const before = documentHash(state());
    const plane = planeHash(doc.active.tiles);
    const tile = tileHash(doc.active.tiles.get('0,0')!);
    expect(documentHash(state())).toBe(before);
    expect(unpack).toHaveBeenCalledTimes(2);

    commit('0,0', 3);
    const after = documentHash(state());
    expect(after).not.toBe(before);
    expect(planeHash(doc.active.tiles)).not.toBe(plane);
    expect(tileHash(doc.active.tiles.get('0,0')!)).not.toBe(tile);
    expect(unpack).toHaveBeenCalledTimes(3);

    doc.undo();
    expect(documentHash(state())).toBe(before);
    doc.redo();
    expect(documentHash(state())).toBe(after);
    expect(unpack).toHaveBeenCalledTimes(3);
  } finally {
    unpack.mockRestore();
  }
});

it('hashes tile positions in sorted order and omits implicit pixels and coverage', () => {
  const entries: [string, TileData][] = [['1,0', pixel(1)], ['0,0', pixel(2)]];
  const tiles = new Map(entries);
  const hash = planeHash(tiles);
  expect(planeHash(new Map(entries.toReversed()))).toBe(hash);
  tiles.set('2,0', new Uint8Array(TILE_BYTES).fill(90, 0, 3));
  expect(planeHash(tiles)).toBe(hash);
  tiles.set('-1,0', tiles.get('1,0')!);
  tiles.delete('1,0');
  expect(planeHash(tiles)).not.toBe(hash);

  const coverage = new Uint8Array(MASK_TILE_PIXELS).fill(91);
  const maskTiles = new Map([['0,0', packMaskTile(coverage)]]);
  expect(planeHash(maskTiles, 91)).toBe(planeHash(new Map(), 91));
  expect(planeHash(maskTiles, 92)).not.toBe(planeHash(new Map(), 92));
  expect(planeHash(new Map(), 92)).not.toBe(planeHash(new Map(), 91));
});

it('covers tree order and nesting, all layer properties, mask state and active edit target', () => {
  const group = { id: 'g', kind: 'group', name: 'Group', opacity: 1, visible: true, blend: 'pass-through' } as const;
  const layer = { ...raster(), parentId: group.id, mask: newMask('mask') };
  const baseline = state([layer, group]);
  const hash = documentHash(baseline);
  const layerChanges: Partial<Layer>[] = [
    { parentId: undefined }, { name: 'Renamed' }, { opacity: 0.8 }, { visible: false }, { blend: 'screen' },
    { clipping: true }, { alphaLock: true }, { mask: undefined },
    ...[{ outside: 0 }, { inverted: true }, { linked: false }, { enabled: false },
      { tiles: new Map([['0,0', packMaskTile(new Uint8Array(MASK_TILE_PIXELS))]]) }
    ].map((patch) => ({ mask: { ...layer.mask, ...patch } }))
  ];
  for (const patch of layerChanges) {
    expect(documentHash(state([{ ...layer, ...patch }, group]))).not.toBe(hash);
  }

  expect(documentHash(state([group, layer]))).not.toBe(hash);
  expect(documentHash({ ...baseline, linearBlending: false })).not.toBe(hash);
  expect(documentHash({ ...baseline, activeId: group.id })).not.toBe(hash);
  expect(documentHash({ ...baseline, maskTarget: true })).not.toBe(hash);
  expect(documentHash({
    ...baseline, activeId: 'new-r',
    nodes: [{ ...layer, id: 'new-r', parentId: 'new-g', mask: { ...layer.mask, id: 'new-m' } }, { ...group, id: 'new-g' }]
  })).toBe(hash);
});

it('captures paged versions before yielding and reuses the read digest synchronously', async () => {
  const before = pixel(9);
  const after = pixel(19);
  const resident = state([raster(new Map([['0,0', before]]))]);
  const ref = { storageId: 'disk', byteLength: before.length };
  const tiles = new Map<string, TileData>([['0,0', ref]]);
  const paged = state([raster(tiles)]);
  const read = vi.fn(async () => before);
  expect(() => documentHash(paged)).toThrow(/storage reader/);
  const pending = documentHash(paged, read);
  tiles.set('0,0', after);
  expect(await pending).toBe(documentHash(resident));
  expect(documentHash(paged)).not.toBe(documentHash(resident));

  tiles.set('0,0', ref);
  expect(documentHash(paged)).toBe(documentHash(resident));
  expect(await documentHash(paged, read)).toBe(documentHash(resident));
  expect(read).toHaveBeenCalledTimes(1);
});

it('retries a storage read after a missing mask tile temporarily reads as outside', async () => {
  const mask = newMask('mask');
  mask.outside = 91;
  const baseline = state([{ ...raster(), mask }]);
  const absent = documentHash(baseline);
  const recovered = packMaskTile(new Uint8Array(MASK_TILE_PIXELS));
  const ref = { storageId: 'mask-ref', byteLength: recovered.length };
  mask.tiles.set('0,0', ref);
  const read = vi.fn<() => Promise<Uint8Array>>()
    .mockResolvedValueOnce(packTile(new Uint8Array(TILE_BYTES)))
    .mockResolvedValueOnce(recovered);
  expect(await documentHash(baseline, read)).toBe(absent);
  const restored = await documentHash(baseline, read);
  expect(restored).not.toBe(absent);
  expect(documentHash(baseline)).toBe(restored);
  expect(read).toHaveBeenCalledTimes(2);
});

it('memoizes an actual stored empty RGBA packet as an implicit tile', async () => {
  const empty = packTile(new Uint8Array(TILE_BYTES));
  const ref = { storageId: 'empty', byteLength: empty.length };
  const paged = state([raster(new Map([['0,0', ref]]))]);
  const read = vi.fn(async () => empty.slice());
  expect(await documentHash(paged, read)).toBe(documentHash(state([raster()])));
  expect(await documentHash(paged, read)).toBe(documentHash(paged));
  expect(read).toHaveBeenCalledTimes(1);
});

it('hashes a reader that reuses one scratch buffer by content, not by buffer identity', async () => {
  const first = pixel(30);
  const second = pixel(40);
  const refA = { storageId: 'scratch-a', byteLength: first.length };
  const refB = { storageId: 'scratch-b', byteLength: second.length };
  const paged = state([raster(new Map<string, TileData>([['0,0', refA], ['1,0', refB]]))]);
  const resident = state([raster(new Map([['0,0', first], ['1,0', second]]))]);
  const scratch = new Uint8Array(TILE_BYTES);
  const read = vi.fn(async (ref: TileData) => {
    scratch.set(ref === refA ? first : second);
    return scratch;
  });

  expect(await documentHash(paged, read)).toBe(documentHash(resident));
  expect(documentHash(paged)).toBe(documentHash(resident));
});

it('reads cold tiles of different planes one at a time through a reused buffer', async () => {
  const first = pixel(50);
  const second = pixel(60);
  const refA = { storageId: 'plane-a', byteLength: first.length };
  const refB = { storageId: 'plane-b', byteLength: second.length };
  const layers = (a: TileData, b: TileData): DocumentNode[] => [
    { ...raster(new Map([['0,0', a]])), id: 'a' },
    { ...raster(new Map([['0,0', b]])), id: 'b' }
  ];
  const scratch = new Uint8Array(TILE_BYTES);
  const read = vi.fn(async (ref: TileData) => {
    scratch.set(ref === refA ? first : second);
    await Promise.resolve();
    return scratch;
  });

  const resident = documentHash({ ...state(layers(first, second)), activeId: 'a' });
  expect(await documentHash({ ...state(layers(refA, refB)), activeId: 'a' }, read)).toBe(resident);
  expect(documentHash({ ...state(layers(refA, refB)), activeId: 'a' })).toBe(resident);
});

it('captures every plane before the first storage read', async () => {
  const cold = pixel(5);
  const ref = { storageId: 'cold', byteLength: cold.length };
  const otherTiles = new Map<string, TileData>([['0,0', pixel(6)]]);
  const nodes: DocumentNode[] = [
    { ...raster(new Map<string, TileData>([['0,0', ref]])), id: 'a' },
    { ...raster(otherTiles), id: 'b' }
  ];
  const expected = documentHash({ ...state(nodes.map((node) => node.id === 'a'
    ? { ...node, tiles: new Map([['0,0', cold]]) }
    : node)), activeId: 'a' });
  const read = vi.fn(async () => {
    otherTiles.set('0,0', pixel(7));
    return cold;
  });

  expect(await documentHash({ ...state(nodes), activeId: 'a' }, read)).toBe(expected);
});

function pixel(value: number) {
  const rgba = new Uint8Array(TILE_BYTES);
  rgba.set([value, 0, 0, 255]);
  return rgba;
}

function raster(tiles = new Map<string, TileData>()): Layer {
  return { id: 'r', name: 'Ink', visible: true, opacity: 1, blend: 'normal', tiles };
}

function state(nodes: DocumentNode[]): DocumentHashState {
  return { nodes, activeId: 'r', maskTarget: false, linearBlending: true };
}

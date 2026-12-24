import { it, expect } from 'vitest';
import { createVirtualPages, prepareLayerOverview, viewLod } from './virtualPages';
import { createDocument } from './document';
import { defaultCamera } from './camera';
import { unpackTile } from './tilePixels';

it('combines four children, including negative tile coordinates, and refreshes after undo', async () => {
  const doc = createDocument();
  const page = { layerId: doc.active.id, level: 1, x: -1, y: -1 };
  const pyramid = createVirtualPages(async (data) => unpackTile(data));
  doc.commit(
    ['-2,-2', '-1,-2', '-2,-1', '-1,-1'].map((key, i) => ({
      layerId: doc.active.id,
      key,
      before: undefined,
      after: new Uint8Array(256 * 256 * 4).fill(40 + i * 40)
    }))
  );
  pyramid.sync(doc.layers);
  const pixels = await pyramid.pagePixels(page);
  expect([pixels[0], pixels[128 * 4], pixels[128 * 256 * 4], pixels[(128 * 256 + 128) * 4]]).toEqual([
    40, 80, 120, 160
  ]);
  doc.undo();
  pyramid.sync(doc.layers);
  expect((await pyramid.pagePixels(page)).every((x) => x === 0)).toBe(true);
  doc.redo();
  pyramid.sync(doc.layers);
  expect(await pyramid.pagePixels(page)).toEqual(pixels);
});
it('uses real neighboring pixels in gutters and invalidates them after a neighboring edit', async () => {
  const doc = createDocument(),
    pyramid = createVirtualPages(async (data) => unpackTile(data));
  const a = new Uint8Array(262144).fill(30),
    b = new Uint8Array(262144).fill(180);
  doc.commit([
    { layerId: doc.active.id, key: '0,0', before: undefined, after: a },
    { layerId: doc.active.id, key: '1,0', before: undefined, after: b }
  ]);
  pyramid.sync(doc.layers);
  const page = { layerId: doc.active.id, level: 0, x: 0, y: 0 };
  const old = pyramid.token(page);
  const pixels = await pyramid.bordered(page);
  expect(pixels[(258 + 256) * 4]).toBe(30);
  expect(pixels[(258 + 257) * 4]).toBe(180);
  doc.commit([{ layerId: doc.active.id, key: '1,0', before: b, after: undefined }]);
  pyramid.sync(doc.layers);
  expect(pyramid.token(page)).not.toBe(old);
  expect((await pyramid.bordered(page))[(258 + 257) * 4]).toBe(0);
});
it('selects a bounded set of overview pages instead of all occupied source tiles', () => {
  const doc = createDocument(),
    pixels = new Uint8Array(262144).fill(255);
  for (let x = -16; x < 16; x++) for (let y = -16; y < 16; y++) doc.active.tiles.set(`${x},${y}`, pixels);
  const pyramid = createVirtualPages(async (data) => unpackTile(data));
  pyramid.sync(doc.layers);
  const selected = pyramid.visible(doc.active.id, { ...defaultCamera(), zoom: 0.05 }, { width: 512, height: 512 }, 1);
  expect(selected).toHaveLength(4);
  expect(selected.every((page) => page.level === 4)).toBe(true);
});

it('does not reuse pixels from a deleted layer when the same ID is restored', async () => {
  const doc = createDocument();
  const pyramid = createVirtualPages(async (data) => unpackTile(data));
  doc.active.tiles.set('0,0', new Uint8Array(262144).fill(30));
  pyramid.sync(doc.layers);
  const page = { layerId: doc.active.id, level: 0, x: 0, y: 0 };
  expect((await pyramid.pagePixels(page))[0]).toBe(30);
  pyramid.sync([]);
  doc.active.tiles.set('0,0', new Uint8Array(262144).fill(180));
  pyramid.sync(doc.layers);
  expect((await pyramid.pagePixels(page))[0]).toBe(180);
});

it('coarsens a large viewport to fit the shared GPU page budget', () => {
  const doc = createDocument();
  const pixel = new Uint8Array(262144);
  for (let x = -400; x <= 400; x += 100)
    for (let y = -400; y <= 400; y += 100) doc.active.tiles.set(`${x},${y}`, pixel);
  const pyramid = createVirtualPages(async (data) => unpackTile(data));
  pyramid.sync(doc.layers);
  expect(
    pyramid.visible(doc.active.id, { ...defaultCamera(), zoom: 0.05 }, { width: 8000, height: 4000 }, 1, 4).length
  ).toBeLessThanOrEqual(4);
});

it('keeps screen-appropriate detail in a large sparse viewport instead of budgeting empty cells', () => {
  const doc = createDocument();
  const raw = new Uint8Array(262144);
  for (let x = -32; x <= 32; x += 4) doc.active.tiles.set(`${x},0`, raw);
  const pages = createVirtualPages(async (data) => unpackTile(data));
  pages.sync(doc.layers);
  const selected = pages.visible(
    doc.active.id,
    { ...defaultCamera(), zoom: 0.05 },
    { width: 2537, height: 2050 },
    1.27,
    64
  );
  expect(selected.length).toBeGreaterThan(0);
  expect(selected.every((page) => page.level === 3)).toBe(true);
  expect(selected).toHaveLength(9);
});

it('reloads stored low resolution without reading high resolution, then rebuilds only edited ancestors', async () => {
  const doc = createDocument({ paged: true });
  const raw = new Uint8Array(262144).fill(40);
  const sources = new Map<string, Uint8Array>();
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 16; x++) {
      const ref = { storageId: crypto.randomUUID(), byteLength: raw.byteLength };
      doc.active.tiles.set(`${x},${y}`, ref);
      sources.set(ref.storageId, raw);
    }
  const stored = new Map<string, Uint8Array>();
  let reads = 0,
    writes = 0;
  const storage = {
    read: async (key: string) => stored.get(key),
    write: (key: string, pixels: Uint8Array) => {
      writes++;
      stored.set(key, pixels);
    }
  };
  const reader = async (data: import('./tilePixels').TileData) => {
    reads++;
    return data instanceof Uint8Array ? data : sources.get(data.storageId)!;
  };
  const page = { layerId: doc.active.id, level: 4, x: 0, y: 0 };
  const first = createVirtualPages(reader, 1024, storage);
  first.sync(doc.layers);
  const original = await first.pagePixels(page);
  expect(reads).toBe(256);
  first.clear();
  reads = 0;
  writes = 0;
  const reopened = createVirtualPages(reader, 1024, storage);
  reopened.sync(doc.layers);
  expect(await reopened.pagePixels(page)).toEqual(original);
  expect(reads).toBe(0);
  expect(writes).toBe(0);
  const before = doc.active.tiles.get('0,0')!;
  const updated = { storageId: crypto.randomUUID(), byteLength: raw.byteLength };
  sources.set(updated.storageId, new Uint8Array(262144).fill(180));
  doc.commit([{ layerId: doc.active.id, key: '0,0', before, after: updated }]);
  reopened.sync(doc.layers);
  const result = await reopened.pagePixels(page);
  expect(result[0]).toBe(180);
  expect(result[16 * 4]).toBe(40);
  expect(reads).toBe(4);
  expect(writes).toBe(4);
  reads = 0;
  writes = 0;
  doc.undo();
  reopened.sync(doc.layers);
  expect(await reopened.pagePixels(page)).toEqual(original);
  expect(reads).toBe(0);
  expect(writes).toBe(0);
});

it('distinguishes missing occupied coverage from known transparent portions of a parent', () => {
  const doc = createDocument();
  const tile = new Uint8Array(262144).fill(128);
  doc.commit([{ layerId: doc.active.id, key: '-3,-3', before: undefined, after: tile }]);
  const pages = createVirtualPages(async (data) => unpackTile(data));
  pages.sync(doc.layers);
  const target = { layerId: doc.active.id, level: 4, x: -1, y: -1 };
  const child = { ...target, level: 0, x: -3, y: -3 };
  expect(pages.isCovered(target, [child])).toBe(true);
  expect(pages.isCovered(target, [])).toBe(false);
  doc.commit([{ layerId: doc.active.id, key: '-1,-1', before: undefined, after: tile }]);
  pages.sync(doc.layers);
  expect(pages.isCovered(target, [child])).toBe(false);
  expect(pages.isCovered(target, [child, { ...child, x: -1, y: -1 }])).toBe(true);
  doc.undo();
  pages.sync(doc.layers);
  expect(pages.isCovered(target, [child])).toBe(true);
  doc.undo();
  pages.sync(doc.layers);
  expect(pages.isCovered(target, [])).toBe(true);
});


it('box filters every RGBA channel with exact scalar rounding, including offset views', async () => {
  const doc = createDocument();
  const source = new Uint8Array(256 * 256 * 4 + 1).subarray(1);
  let seed = 73491;
  for (let i = 0; i < source.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    source[i] = seed >>> 24;
  }
  doc.commit([{ layerId: doc.active.id, key: '0,0', before: undefined, after: source }]);
  const pyramid = createVirtualPages(async data => unpackTile(data));
  pyramid.sync(doc.layers);
  const actual = await pyramid.pagePixels({ layerId: doc.active.id, level: 1, x: 0, y: 0 });
  const expected = new Uint8Array(256 * 256 * 4);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) for (let c = 0; c < 4; c++) {
    const at = (y * 512 + x * 2) * 4 + c;
    expected[(y * 256 + x) * 4 + c] = Math.round((source[at]! + source[at + 4]! + source[at + 1024]! + source[at + 1028]!) / 4);
  }
  expect(actual).toEqual(expected);
});

it('selects LOD from display density and then coarsens for the occupied page budget', () => {
  expect(viewLod(0.24, 1.75)).toBe(1);
  expect(viewLod(0.05, 1.75)).toBe(3);
  expect(viewLod(0.5, 1)).toBe(viewLod(0.25, 2));
  const doc = createDocument();
  const pixels = new Uint8Array(256 * 256 * 4);
  for (let y = -8; y < 8; y++) for (let x = -8; x < 8; x++) doc.active.tiles.set(`${x},${y}`, pixels);
  const pages = createVirtualPages(async data => unpackTile(data)); pages.sync(doc.layers);
  const camera = { ...defaultCamera(), zoom: 1 };
  const size = { width: 4096, height: 4096 };
  const detailed = pages.visible(doc.active.id, camera, size, 1, 256);
  const bounded = pages.visible(doc.active.id, camera, size, 1, 4);
  expect(detailed[0]!.level).toBe(0);
  expect(bounded[0]!.level).toBeGreaterThan(detailed[0]!.level);
  expect(bounded.length).toBeLessThanOrEqual(4);
});

it('prepares a whole replacement privately and reuses the same overview after storage capture', async () => {
  const changes = Array.from({ length: 16 }, (_, i) => ({
    layerId: 'layer', key: `${i - 8},-1`, before: undefined, after: new Uint8Array(256 * 256 * 4).fill(i+32)
  }));
  const prepared = await prepareLayerOverview('layer', changes);
  expect(prepared!.interiors.size).toBe(2);
  const stored = new Map<string, Uint8Array>();
  const layer = { id: 'layer', tiles: new Map(changes.map(({key, after}) => [key, {storageId: key, byteLength: after.byteLength}])) };
  const open = () => createVirtualPages(async () => { throw new Error('Unexpected full-resolution read'); }, undefined, {
    read: async (key) => stored.get(key),
    write(key, pixels) { stored.set(key, pixels); }
  });
  const pages = open();
  pages.sync([layer]);
  const roots = pages.overview(layer.id, 16);
  await pages.retain(roots, prepared);
  expect(stored.size).toBe(2);

  const reference = createVirtualPages(async (data) => unpackTile(data));
  reference.sync([{ id: layer.id, tiles: new Map(prepared!.tiles) }]);
  const reopened = open();
  reopened.sync([layer]);
  for (const root of roots) {
    const expected = await reference.bordered(root);
    expect(Buffer.compare(await pages.bordered(root), expected)).toBe(0);
    expect(Buffer.compare(await reopened.bordered(root), expected)).toBe(0);
  }
});

it('keeps storage identities when preparing the overview of a tile-aligned move', async () => {
  const layerId = 'layer';
  const changes = Array.from({ length: 16 }, (_, i) => ({
    layerId, key: `${i},0`, before: undefined, after: { storageId: `source-${i}`, byteLength: 256 * 256 * 4 }
  }));
  const loaded = new Map(changes.map(({ key, after }, i) => [key, new Uint8Array(after.byteLength).fill(i+1)]));
  expect(await prepareLayerOverview(layerId, changes)).toBeUndefined();
  const prepared = await prepareLayerOverview(layerId, changes, undefined, (key) => loaded.get(key));
  expect(prepared!.tiles.get('0,0')).toBe(changes[0]!.after);
  const row = prepared!.interiors.get('4/0,0')!;
  expect([row[0], row[16 * 4], row[255 * 4]]).toEqual([1, 2, 16]);
});

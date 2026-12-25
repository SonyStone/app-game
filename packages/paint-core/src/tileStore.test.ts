import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { defaultCamera } from './camera';
import { createDocument } from './document';
import { restoreDocument, snapshotDocument, type EngineHandoff } from './storage';
import { packTile, TILE_BYTES, unpackTile, type TileData } from './tilePixels';
import { createTileStore, uselessOverviews } from './tileStore';
import { createVirtualPages } from './virtualPages';

it('keeps tiles captured while collection waits behind earlier saves', async () => {
  // A zero RAM budget evicts clean tiles, so the final read must come from IndexedDB.
  const store = await createTileStore('collect-race', 0);
  const pixels = new Uint8Array(256 * 256 * 4).fill(7);
  let live: TileData[] = [];

  const running = store.flush();
  const queued = store.flush();
  const collected = store.collect(() => live);
  const tile = store.capture(pixels);
  live = [tile];
  await Promise.all([running, queued, collected]);

  await expect(store.read(tile)).resolves.toEqual(pixels);
  await store.close();
});

it('removes tiles that no live reference or checkpoint uses', async () => {
  const store = await createTileStore('collect-unused', 0);
  const tile = store.capture(new Uint8Array(16).fill(1));
  await store.flush();

  await store.collect(() => []);

  // A tile the drawing still refers to reads as transparent, and is counted as missing.
  expect(unpackTile(await store.read(tile)).every((byte) => byte === 0)).toBe(true);
  expect(store.stats().missingTiles).toBe(1);
  await store.close();
});

it('collects evicted history over repeated checkpoints while preserving undo and the saved drawing', async () => {
  const name = 'checkpoint-endurance';
  const store = await createTileStore(name, 0);
  const document = createDocument({ paged: true });
  const key = '0,0';
  const current = () => document.active.tiles.get(key);
  try {
    for (let version = 1; version <= 500; version++) {
      const pixels = new Uint8Array(TILE_BYTES);
      new DataView(pixels.buffer).setUint16(0, version);
      pixels[3] = 255;
      const after = store.capture(packTile(pixels));
      document.commit([{ layerId: document.active.id, key, before: current(), after }]);
      if (version % 50 !== 0) {
        continue;
      }

      await store.save(snapshotDocument(document.nodes, document.active.id, defaultCamera()));
      await store.collect(() => document.snapshots());
      expect(store.stats()).toMatchObject({ ramBytes: 0, dirtyBytes: 0, pendingLoads: 0, missingTiles: 0 });
      expect((await getRecords(name, 'tiles')).size).toBe(Math.min(version, 101));
    }

    for (let step = 0; step < 100; step++) {
      document.undo();
    }
    expect(document.undo()).toBeUndefined();
    expect(readVersion(await store.read(current()!))).toBe(400);
  } finally {
    await store.close();
  }

  const reopened = await createTileStore(name, 0);
  try {
    const saved = await reopened.load();
    const tile = saved!.layers[0]!.tiles.get(key)!;
    expect(readVersion(await reopened.read(tile))).toBe(500);
  } finally {
    await reopened.close();
  }

  function readVersion(tile: Uint8Array) {
    const pixels = unpackTile(tile);
    return new DataView(pixels.buffer, pixels.byteOffset).getUint16(0);
  }
});

it('persists navigation in the view record without rewriting the checkpoint or staged tiles', async () => {
  const store = await createTileStore('view-record');
  const document = restoreDocument(checkpoint({ x: 1, y: 2, zoom: 1, angle: 0, mirrored: false }));
  await store.save(snapshotDocument(document.layers, document.activeId, document.camera));
  const staged = store.capture(new Uint8Array(256 * 256 * 4).fill(3));

  await store.saveView({ x: 40, y: -8, zoom: 2, angle: 0.5, mirrored: true });

  expect(store.stats().dirtyBytes).toBe(256 * 256 * 4); // Navigation does not flush staged pixels.
  await store.close();
  const reopened = await createTileStore('view-record');
  const loaded = await reopened.load();
  expect(loaded?.camera).toEqual({ x: 40, y: -8, zoom: 2, angle: 0.5, mirrored: true });
  expect(loaded?.layers.map((layer) => layer.id)).toEqual(['layer-1']);
  // Never written: it reads as transparent and counts as missing.
  expect(unpackTile(await reopened.read(staged)).every((byte) => byte === 0)).toBe(true);
  expect(reopened.stats().missingTiles).toBe(1);
  await reopened.close();
});

it('keeps a handoff with the checkpoint it was saved with, and drops it with the next checkpoint', async () => {
  const store = await createTileStore('handoff-record', 0);
  const document = createDocument();
  const pixels = new Uint8Array(256 * 256 * 4).fill(5);
  document.commit([{ layerId: 'layer-1', key: '0,0', before: undefined, after: pixels }]);
  document.undo();
  document.persist(store.capture);
  const save = (handoff?: EngineHandoff) =>
    store.save(snapshotDocument(document.layers, document.active.id, defaultCamera()), handoff);
  await save({ version: 1, history: document.history(), tools: { version: 1 } });
  await store.close();

  const reopened = await createTileStore('handoff-record', 0);
  const loaded = await reopened.load();
  expect(loaded?.handoff?.tools).toEqual({ version: 1 });
  const next = createDocument();
  next.replace(loaded!.layers, loaded!.activeId);
  next.restoreHistory(loaded!.handoff!.history);
  next.redo();
  // The redone stroke reads from IndexedDB: the RAM budget is zero.
  expect(await reopened.read(next.active.tiles.get('0,0')!)).toEqual(pixels);

  await reopened.save(snapshotDocument(next.layers, next.active.id, defaultCamera()));
  expect((await reopened.load())?.handoff).toBeUndefined();
  await reopened.close();
});

it('injects a checkpoint failure without consuming it on view saves, staging or collection', async () => {
  const store = await createTileStore('checkpoint-failure');
  const first = defaultCamera();
  const next = { ...first, zoom: 2 };
  const document = createDocument();
  const snapshot = snapshotDocument(document.nodes, document.activeId, first);
  await store.save(snapshot);
  store.injectCheckpointFailure!();
  await store.saveView(next);
  await store.flush();
  await store.collect(() => []);

  await expect(store.save(snapshot)).rejects.toThrow('Injected Paint storage write failure.');
  expect((await store.load())?.camera).toEqual(next);
  await store.save(snapshot);
  expect((await store.load())?.camera).toEqual(first);
  await store.close();
});

it('restores existing version 3 checkpoints that have no view record', async () => {
  const name = 'legacy-checkpoint';
  const legacy = { ...checkpoint({ x: 7, y: 9, zoom: 0.5, angle: 0, mirrored: false }), version: 3, overviewKeys: [] };
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(name, 3);
    request.onupgradeneeded = () => {
      for (const store of ['documents', 'tiles', 'overviews', 'overviewIndex']) request.result.createObjectStore(store);
    };
    request.onsuccess = () => {
      const tx = request.result.transaction('documents', 'readwrite');
      tx.objectStore('documents').put(legacy, 'current');
      tx.oncomplete = () => {
        request.result.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    request.onerror = () => reject(request.error);
  });

  const store = await createTileStore(name);
  expect((await store.load())?.camera).toEqual({ x: 7, y: 9, zoom: 0.5, angle: 0, mirrored: false });

  // A later full checkpoint also refreshes the view record.
  const restored = (await store.load())!;
  await store.save(snapshotDocument(restored.layers, restored.activeId, { ...restored.camera, x: 11 }));
  await store.close();
  const reopened = await createTileStore(name);
  expect((await reopened.load())?.camera.x).toBe(11);
  await reopened.close();
});

it('keeps the checkpoint camera when the view record is malformed', async () => {
  const store = await createTileStore('malformed-view');
  const document = restoreDocument(checkpoint({ x: 3, y: 4, zoom: 1, angle: 0, mirrored: false }));
  await store.save(snapshotDocument(document.layers, document.activeId, document.camera));
  await store.saveView({ x: 0, y: 0, zoom: 1000, angle: 0, mirrored: false });

  expect((await store.load())?.camera).toEqual({ x: 3, y: 4, zoom: 1, angle: 0, mirrored: false });
  await store.close();
});

function checkpoint(camera: { x: number; y: number; zoom: number; angle: number; mirrored: boolean }) {
  return {
    version: 2,
    tileSize: 256,
    activeId: 'layer-1',
    camera,
    layers: [{ id: 'layer-1', name: 'Layer 1', visible: true, opacity: 1, blend: 'normal', tiles: [] }]
  };
}

it('tracks unsaved bytes incrementally across capture and flush', async () => {
  const store = await createTileStore('dirty-bytes');
  store.capture(new Uint8Array(64).fill(1));
  const second = new Uint8Array(32).fill(2);
  store.capture(second);
  store.capture(second);
  expect(store.stats().dirtyBytes).toBe(96);

  await store.flush();

  expect(store.stats().dirtyBytes).toBe(0);
  await store.close();
});

it('reads corrupt and truncated tile records as transparent instead of returning wrong pixels', async () => {
  const store = await createTileStore('corrupt-tiles', 0);
  const tile = store.capture(new Uint8Array(64).fill(5));
  const other = store.capture(new Uint8Array(64).fill(6));
  await store.flush();
  await store.close();
  await putRecords('corrupt-tiles', 'tiles', [
    [tile.storageId, new Uint8Array(32)],
    [other.storageId, 'not pixels']
  ]);

  const reopened = await createTileStore('corrupt-tiles', 0);
  for (const lost of [tile, other]) {
    expect(unpackTile(await reopened.read(lost)).every((byte) => byte === 0)).toBe(true);
  }

  expect(reopened.stats().missingTiles).toBe(2);
  await reopened.close();
});

it('surfaces a corrupt checkpoint instead of opening an empty document', async () => {
  const valid = await createTileStore('corrupt-checkpoint');
  const document = restoreDocument(checkpoint({ x: 0, y: 0, zoom: 1, angle: 0, mirrored: false }));
  await valid.save(snapshotDocument(document.layers, document.activeId, document.camera));
  await valid.close();

  for (const corrupt of [
    { ...checkpoint({ x: 0, y: 0, zoom: 1, angle: 0, mirrored: false }), version: 3, activeId: 'missing' },
    { version: 3, layers: 'truncated' }
  ]) {
    await putRecords('corrupt-checkpoint', 'documents', [['current', corrupt]]);
    const store = await createTileStore('corrupt-checkpoint');
    await expect(store.load()).rejects.toThrow();
    await store.close();
  }
});

it('keeps the previous checkpoint and pinned pixels when a checkpoint transaction aborts, then retries', async () => {
  const name = 'aborted-checkpoint';
  const store = await createTileStore(name, 0);
  const first = restoreDocument(checkpoint({ x: 1, y: 1, zoom: 1, angle: 0, mirrored: false }));
  const firstPixels = new Uint8Array(256 * 256 * 4).fill(10);
  first.layers[0]!.tiles.set('0,0', firstPixels);
  await store.save(snapshotDocument(first.layers, first.activeId, first.camera));

  const secondPixels = new Uint8Array(256 * 256 * 4).fill(20);
  first.layers[0]!.tiles.set('1,0', secondPixels);
  const second = snapshotDocument(first.layers, first.activeId, { ...first.camera, x: 2 });
  // Storage quota is enforced by aborting the write transaction; nothing it wrote may become visible.
  const restore = abortNextWriteTransaction();
  try {
    await expect(store.save(second)).rejects.toThrow('Tile checkpoint failed.');
  } finally {
    restore();
  }

  expect(store.stats().dirtyBytes).toBe(secondPixels.byteLength);
  const afterFailure = await createTileStore(name, 0);
  const previous = (await afterFailure.load())!;
  expect(previous.camera.x).toBe(1);
  expect([...previous.layers[0]!.tiles.keys()]).toEqual(['0,0']);
  await expect(afterFailure.read(previous.layers[0]!.tiles.get('0,0')!)).resolves.toEqual(firstPixels);
  await afterFailure.close();

  await store.save(second);
  expect(store.stats().dirtyBytes).toBe(0);
  await store.close();
  const reopened = await createTileStore(name, 0);
  const saved = (await reopened.load())!;
  expect(saved.camera.x).toBe(2);
  await expect(reopened.read(saved.layers[0]!.tiles.get('1,0')!)).resolves.toEqual(secondPixels);
  await reopened.close();
});

/** Writes raw records, bypassing the store, to model corruption or a partial write from another version. */
async function putRecords(name: string, store: string, records: [IDBValidKey, unknown][]) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    for (const [key, value] of records) tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

/** Aborts the next read-write transaction after its requests are issued, as the browser does when quota is exceeded. */
function abortNextWriteTransaction() {
  const transaction = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<IDBDatabase['transaction']>) {
    const tx = transaction.apply(this, args);

    if (args[1] === 'readwrite') {
      IDBDatabase.prototype.transaction = transaction;
      queueMicrotask(() => tx.abort());
    }

    return tx;
  } as IDBDatabase['transaction'];
  return () => {
    IDBDatabase.prototype.transaction = transaction;
  };
}

it('stores tiles compressed and still reads tiles stored before compression', async () => {
  const name = 'compressed-tiles';
  const flat = new Uint8Array(256 * 256 * 4).fill(90);
  const store = await createTileStore(name);
  const ref = store.capture(flat);
  if (ref instanceof Uint8Array) throw new Error('expected a reference');
  await store.flush();
  await store.close();

  const records = await getRecords(name, 'tiles');
  expect((records.get(ref.storageId) as Uint8Array).byteLength).toBeLessThan(flat.byteLength / 50);

  const legacy = { storageId: crypto.randomUUID(), byteLength: flat.byteLength };
  await putRecords(name, 'tiles', [[legacy.storageId, flat]]);
  const reopened = await createTileStore(name);
  await expect(reopened.read(ref)).resolves.toEqual(flat);
  await expect(reopened.read(legacy)).resolves.toEqual(flat);
  await reopened.close();
});

/** Reads every record of `store`, bypassing the tile store. */
async function getRecords(name: string, store: string) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const records = await new Promise<Map<IDBValidKey, unknown>>((resolve, reject) => {
    const tx = db.transaction(store);
    const keys = tx.objectStore(store).getAllKeys();
    const values = tx.objectStore(store).getAll();
    tx.oncomplete = () => resolve(new Map(keys.result.map((key, index) => [key, values.result[index]])));
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  return records;
}

it('keeps the overviews of the saved drawing and few of its past, however long it is edited', async () => {
  const name = 'overview-endurance';
  const store = await createTileStore(name, 0);
  const document = createDocument({ paged: true });
  const key = '0,0';
  const pages = createVirtualPages(store.read, undefined, store.overviews);
  const edit = async (version: number) => {
    const pixels = new Uint8Array(TILE_BYTES).fill(255);
    new DataView(pixels.buffer).setUint16(0, version);
    const after = store.capture(packTile(pixels));
    document.commit([{ layerId: document.active.id, key, before: document.active.tiles.get(key), after }]);
    pages.sync([...document.layers]);
    await pages.pagePixels({ layerId: document.active.id, level: 6, x: 0, y: 0 });
  };

  try {
    for (let version = 1; version <= 150; version++) {
      await edit(version);
    }

    await store.save(snapshotDocument(document.nodes, document.active.id, defaultCamera()));
    expect((await getRecords(name, 'overviews')).size).toBe(150 * 6);
    await store.collect(() => document.snapshots());

    // Six levels over the tile, for the drawing and the versions undo and redo still have.
    const stored = await getRecords(name, 'overviews');
    expect(stored.size).toBe(101 * 6);
    expect([...(await getRecords(name, 'overviewIndex')).keys()].sort()).toEqual([...stored.keys()].sort());

    // Without its history the drawing keeps only its own, and reads them instead of making them again.
    await store.collect(() => []);
    expect((await getRecords(name, 'overviews')).size).toBe(6);
    const reopened = createVirtualPages(store.read, undefined, store.overviews);
    reopened.sync([...document.layers]);
    await reopened.pagePixels({ layerId: document.active.id, level: 6, x: 0, y: 0 });
    expect(reopened.stats()).toMatchObject({ builtPages: 0, restoredPages: 1 });
  } finally {
    await store.close();
  }
});

it('keeps every overview right through deep undo and redo, repeated saves and another session', async () => {
  const name = 'overview-undo';
  const document = createDocument({ paged: true });
  const page = { layerId: document.active.id, level: 6, x: 0, y: 0 };
  const collect = async (store: Awaited<ReturnType<typeof createTileStore>>) => {
    await store.save(snapshotDocument(document.nodes, document.active.id, defaultCamera()));
    await store.collect(() => document.snapshots());
  };
  /** The page as the stored overviews give it, and as the tiles alone do. */
  const check = async (store: Awaited<ReturnType<typeof createTileStore>>, pages: ReturnType<typeof createVirtualPages>) => {
    const layers = [...document.layers];
    pages.sync(layers);
    const plain = createVirtualPages(store.read);
    plain.sync(layers);
    expect(Buffer.compare(await pages.pagePixels(page), await plain.pagePixels(page))).toBe(0);
  };

  const store = await createTileStore(name, 0);
  const pages = createVirtualPages(store.read, undefined, store.overviews);
  for (let version = 1; version <= 40; version++) {
    const pixels = new Uint8Array(TILE_BYTES).fill(version * 5);
    const key = `${version % 3},0`;
    const after = store.capture(packTile(pixels));
    document.commit([{ layerId: page.layerId, key, before: document.active.tiles.get(key), after }]);
    await check(store, pages);
    if (version % 7 === 0) {
      await Promise.all([collect(store), collect(store)]);
    }
  }

  for (const steps of [30, -12, 5, -23]) {
    for (let step = 0; step < Math.abs(steps); step++) {
      if (steps > 0) {
        document.undo();
      } else {
        document.redo();
      }

      await check(store, pages);
    }

    await collect(store);
    await check(store, createVirtualPages(store.read, undefined, store.overviews));
  }

  await store.close();
  const reopened = await createTileStore(name, 0);
  await reopened.load();
  await reopened.collect(() => []);
  await check(reopened, createVirtualPages(reopened.read, undefined, reopened.overviews));
  expect(reopened.stats().missingTiles).toBe(0);
  await reopened.close();
});

it('tells overviews that can still be read from those that cannot', () => {
  const page = (key: string, parts?: string[], bytes = 1, touched = 0) => ({ key, bytes, touched, parts });
  const useless = (pages: ReturnType<typeof page>[], pinned: string[] = []) =>
    uselessOverviews(pages, new Set(['now', 'still']), new Set(['now', 'still', 'before']), new Set(pinned)).sort();

  const current = page('current', ['now', 'still']);
  const top = page('top', ['current']);
  const undone = page('undone', ['before', 'still']);
  const orphan = page('orphan', ['gone', 'still']);
  const above = page('above', ['orphan', 'current']);
  expect(useless([top, current, undone, orphan, above])).toEqual(['above', 'orphan']);

  // Stored before pages told their parts: only those the drawing names stay.
  const old = page('old');
  expect(useless([old, page('over-old', ['old', 'now'])])).toEqual(['old', 'over-old']);
  expect(useless([old, page('over-old', ['old', 'now'])], ['old'])).toEqual([]);

  // Undo keeps the latest 16 MiB; the drawing keeps all of its own.
  const large = 10 * 1048576;
  expect(
    useless([
      page('first', ['before'], large, 1),
      page('second', ['before', 'now'], large, 2),
      page('own', ['now'], large, 0),
      page('own too', ['still'], large, 0)
    ])
  ).toEqual(['first']);
});

import { commandBatch } from '@app-game/paint-gpu/commandBatch';
import type { TgpuRoot } from 'typegpu';
import { expect, it, vi } from 'vitest';
import type { Result } from '../asyncResult';
import { createDocument } from '../document';
import { createStrokeData } from './strokeState';
import { createTileResidency } from './tileResidency';
import { tileId } from './tileTextures';

const capture = vi.hoisted(() => vi.fn(async (textures: number[]) => ({
  ready: Promise.resolve<Result<Uint8Array[]>>({ ok: true, value: textures.map(id => Uint8Array.of(id)) })
})));

vi.mock('./readbackQueue', () => ({ createReadbackQueue: () => ({ capture }) }));
vi.mock('./tileTextures', async original => ({
  ...(await original<typeof import('./tileTextures')>()),
  createTile: (_root: unknown, pixels: Uint8Array) => ({ texture: pixels[0], strokeDirty: false }),
  replacePixels: vi.fn()
}));

it('refreshes resident pickups in eviction order without loading a missing tile', async () => {
  const { layer, cache, commands } = await fullCache();
  const oldest = tileId(layer.id, '0,0');
  const missing = tileId(layer.id, '8,0');
  expect(cache.useResident(missing)).toBeUndefined();
  expect(cache.has(missing)).toBe(false);
  expect(cache.useResident(oldest)).toBe(cache.get(oldest));

  await cache.ensureDeposit(layer, [{ key: '8,0' }], commands);
  expect(cache.has(oldest)).toBe(true);
  expect(cache.has(tileId(layer.id, '1,0'))).toBe(false);
  expect(capture.mock.calls.map(([textures]) => textures)).toEqual([[1]]);
});

it('retains later hits and groups transient snapshots within the staging limit', async () => {
  const { layer, stroke, cache, commands } = await fullCache();
  const first = cache.get(tileId(layer.id, '0,0'));
  const last = cache.get(tileId(layer.id, '7,0'));
  // Six misses in an eight-tile cache with four staging slots. The oldest tile is needed last.
  const destinations = [8, 9, 10, 11, 12, 13, 7, 0].map(x => ({ key: `${x},0` }));
  const tiles = await cache.ensureDeposit(layer, destinations, commands);
  await cache.awaitSnapshots([...stroke.tiles.values()].map(snapshot => snapshot.pending));

  expect(tiles[6]).toBe(last);
  expect(tiles[7]).toBe(first);
  expect(new Set(tiles).size).toBe(8);
  expect(capture.mock.calls.map(([textures]) => textures)).toEqual([[1, 2, 3, 4], [5, 6]]);
  for (let x = 1; x <= 6; x++) {
    expect(stroke.tiles.get(tileId(layer.id, `${x},0`))?.output).toEqual(Uint8Array.of(x));
  }
});

it('keeps the next pickup resident without reading it back or predicting when every tile hits', async () => {
  const { layer, cache, commands } = await fullCache();
  const pickup = cache.get(tileId(layer.id, '0,0'));
  const upcoming = vi.fn(() => ['0,0', '2,0']);

  await cache.ensureDeposit(layer, [{ key: '8,0' }, { key: '9,0' }], commands, upcoming);
  expect(capture.mock.calls.map(([textures]) => textures)).toEqual([[1, 3]]);

  const tiles = await cache.ensureDeposit(layer, [{ key: '0,0' }, { key: '2,0' }], commands, upcoming);
  expect(tiles[0]).toBe(pickup);
  expect(upcoming).toHaveBeenCalledOnce();
  expect(capture).toHaveBeenCalledOnce();
});

it('recycles predicted tiles in LRU order before sacrificing a current destination', async () => {
  const { layer, cache, commands } = await fullCache();
  const pinned = cache.get(tileId(layer.id, '0,0'));
  const destinations = [8, 9, 10, 11, 12, 13, 0].map((x) => ({ key: `${x},0` }));
  const tiles = await cache.ensureDeposit(layer, destinations, commands, () => ['2,0', '1,0', '6,0']);

  expect(tiles.at(-1)).toBe(pinned);
  expect(capture.mock.calls.map(([textures]) => textures)).toEqual([[3, 4, 5, 7], [1, 2]]);
  expect(cache.has(tileId(layer.id, '6,0'))).toBe(true);
});

it('rejects an oversized deposit before recycling any destination', async () => {
  const { layer, cache, commands } = await fullCache();
  const destinations = Array.from({ length: 9 }, (_, x) => ({ key: `${x + 8},0` }));
  await expect(cache.ensureDeposit(layer, destinations, commands)).rejects.toThrow(RangeError);
  expect(capture).not.toHaveBeenCalled();
});

it('reports an early map failure only to the caller while later batches wait for capacity', async () => {
  const { layer, cache } = await fullCache();
  const error = new Error('map failed');
  capture.mockResolvedValueOnce({ ready: Promise.resolve({ ok: false, error }) });
  capture.mockImplementationOnce(async () => {
    // Cross a task boundary so the host would report a detached rejection.
    await new Promise(resolve => setTimeout(resolve, 0));
    return { ready: Promise.resolve({ ok: true, value: [] }) };
  });

  const ids = Array.from({ length: 8 }, (_, x) => tileId(layer.id, `${x},0`));
  await expect(cache.readBack(ids)).rejects.toBe(error);
  expect(capture).toHaveBeenCalledTimes(2);
});

async function fullCache() {
  capture.mockClear();
  const layer = createDocument().active;
  const stroke = createStrokeData();
  stroke.current = { layer, solver: { transient: true } as NonNullable<typeof stroke.current>['solver'] };
  const root = { device: {}, unwrap: (texture: unknown) => texture } as unknown as TgpuRoot;
  const cache = createTileResidency(root, {} as ReturnType<TgpuRoot['createSampler']>, stroke, { cacheTiles: 8 });
  cache.configure(true);
  const commands = commandBatch(root.device);
  for (let x = 0; x < 8; x++) {
    const key = `${x},0`;
    layer.tiles.set(key, Uint8Array.of(x));
    const tile = await cache.ensure(layer, key);
    tile.strokeDirty = true;
    stroke.tiles.set(tileId(layer.id, key), { before: layer.tiles.get(key) });
  }

  return { layer, cache, stroke, commands };
}

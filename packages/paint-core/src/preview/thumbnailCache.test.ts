import { brushToFormValues } from '@app-game/abr-brush/form';
import { pixels } from '@app-game/abr-parser';
import { webcrypto } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import { readThumbnail, storeThumbnail, thumbnailKey, thumbnailSize } from './thumbnailCache';

afterEach(() => vi.unstubAllGlobals());

test('layout jitter keeps the raster; major resizes choose another stable resolution', () => {
  const size = thumbnailSize(300);
  for (const width of [290, 301, 320, 380, 280]) expect(thumbnailSize(width, size)).toBe(size);
  expect(thumbnailSize(600, size)).toBe(512);
  expect(thumbnailSize(120, size)).toBe(128);
});

test('cache keys survive resource reloading and invalidate for changed settings or pixels', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const input = {
    values: brushToFormValues({
      id: 'a',
      name: 'Brush',
      preset: { kind: 'brush', sourceId: 'fixture', ...{}, tip: { kind: 'computed', diameter: pixels(20) } },
      resources: [],
      source: { format: 'abr-codec/v1' as const, bytes: new Uint8Array() }
    }),
    width: 256,
    height: 100,
    dpr: 1,
    color: '#fff',
    background: '#333',
    flow: 1,
    opacity: 1
  };
  const tip = { width: 2, height: 2, depth: 8 as const, data: new Uint8Array([0, 20, 50, 255]) };
  const keyFor = (input: typeof inputValue, tipValue = tip) =>
    thumbnailKey({
      kind: 'abr',
      input,
      tip: tipValue,
      width: input.width,
      height: input.height,
      dpr: input.dpr,
      background: input.background
    });
  const inputValue = input;
  const key = await keyFor(input, tip);
  expect(await keyFor(structuredClone(input), structuredClone(tip))).toBe(key);
  expect(await keyFor({ ...input, values: { ...input.values, name: 'Renamed' } }, tip)).toBe(key);
  expect(await keyFor({ ...input, width: 512 }, tip)).not.toBe(key);
  expect(await keyFor({ ...input, values: { ...input.values, diameter: 30 } }, tip)).not.toBe(key);
  expect(await keyFor(input, { ...tip, data: new Uint8Array(4) })).not.toBe(key);

  const brushBase = {
    kind: 'brush' as const,
    brush: { size: 24, hardness: 0.5 },
    width: 76,
    height: 76,
    dpr: 2,
    background: '#ffffff'
  };
  const strokeKey = await thumbnailKey({ ...brushBase, variant: 'stroke' });
  const shortKey = await thumbnailKey({ ...brushBase, variant: 'short' });
  const dabKey = await thumbnailKey({ ...brushBase, variant: 'dab' });
  expect(new Set([strokeKey, shortKey, dabKey]).size).toBe(3);
});

test('keeps a passing sample in memory only, under the key its settled twin has', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const put = vi.fn(async () => {});
  vi.stubGlobal('caches', { open: async () => ({ put, keys: async () => [], match: async () => undefined }) });
  vi.stubGlobal('location', { origin: 'http://localhost' });
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext = () => ({ drawImage: () => {} });
      convertToBlob = async () => new Blob(['png']);
    }
  );
  const bitmap = { width: 1, height: 1 } as ImageBitmap;
  storeThumbnail('passing', bitmap, false);
  await vi.waitFor(async () => expect(await readThumbnail('passing')).toBeDefined());
  expect(put).not.toHaveBeenCalled();
  storeThumbnail('settled', bitmap);
  await vi.waitFor(() => expect(put).toHaveBeenCalledOnce());

  const sample = { kind: 'brush' as const, brush: { size: 24 }, width: 76, height: 76, dpr: 2, background: '#ffffff' };
  expect(await thumbnailKey({ ...sample, thumbnail: 'session' })).toBe(await thumbnailKey({ ...sample, thumbnail: true }));
});

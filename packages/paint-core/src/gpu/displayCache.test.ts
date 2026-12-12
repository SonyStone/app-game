import { commandBatch } from '@app-game/paint-gpu/commandBatch';
import type { TgpuRoot } from 'typegpu';
import { expect, it, vi } from 'vitest';
import { TILE_BYTES } from '../tilePixels';
import { createDisplayCache } from './displayCache';
import { createMipmapEnsurer } from './tileTextures';

it('reduces and copies in one submission, then extends a cached view from its last valid mip', () => {
  const { cache, generate, encoder, queue } = fixture();
  const pixels = new Uint8Array(TILE_BYTES);
  const entry = cache.get('layer/0,0', pixels, 0.2);

  expect(generate).toHaveBeenCalledWith(expect.anything(), 0, 4, encoder);
  expect(encoder.copyTextureToTexture.mock.calls.map(([source, target, size]) =>
    [source.mipLevel, target.mipLevel, size]
  )).toEqual([[2, 0, [64, 64]], [3, 1, [32, 32]], [4, 2, [16, 16]]]);
  expect(queue.submit).toHaveBeenCalledOnce();
  expect(entry.mipLevelReady).toBe(2);

  expect(cache.find('layer/0,0', pixels, 0.025)).toBe(entry);
  createMipmapEnsurer(generate)(entry, 5, encoder as unknown as GPUCommandEncoder);
  expect(generate).toHaveBeenLastCalledWith(entry.texture, 2, 5, encoder);
  expect(entry.mipLevelReady).toBe(5);
  expect(queue.writeTexture).toHaveBeenCalledOnce();
});

it('stops at the one-pixel mip for a deeply zoomed-out view', () => {
  const { cache, generate, encoder } = fixture();
  const entry = cache.get('layer/0,0', new Uint8Array(TILE_BYTES), 1 / 512);

  expect(generate).toHaveBeenCalledWith(expect.anything(), 0, 8, encoder);
  expect(encoder.copyTextureToTexture).toHaveBeenCalledOnce();
  expect(encoder.copyTextureToTexture).toHaveBeenCalledWith(
    expect.objectContaining({ mipLevel: 8 }), { texture: entry.texture, mipLevel: 0 }, [1, 1]
  );
  expect(entry.mipLevelReady).toBe(0);
});

it('submits a group of reductions before overwriting a shared upload slot', () => {
  const { cache, queue, device } = fixture();
  const frame = commandBatch(device);
  const pixels = new Uint8Array(TILE_BYTES);
  for (let x = 0; x < 5; x++) {
    cache.get(`layer/${x},0`, pixels, 0.25, pixels, frame.flush, 'rgba8unorm', frame);
  }

  const uploads = queue.writeTexture.mock.calls.map(([destination]) => destination.texture);
  expect(new Set(uploads).size).toBe(4);
  expect(uploads[4]).toBe(uploads[0]);
  expect(queue.submit).toHaveBeenCalledOnce();
  expect(queue.submit.mock.invocationCallOrder[0]).toBeLessThan(queue.writeTexture.mock.invocationCallOrder[4]!);
  frame.flush();
  expect(queue.submit).toHaveBeenCalledTimes(2);
});

function fixture() {
  const encoder = { copyTextureToTexture: vi.fn(), finish: vi.fn() };
  const queue = { writeTexture: vi.fn(), submit: vi.fn() };
  const root = {
    createTexture: (props: unknown) => ({ $usage: () => ({ props }) }),
    createBuffer: () => ({ $usage: () => ({}) }),
    createBindGroup: vi.fn(),
    unwrap: (value: unknown) => value,
    device: { queue, createCommandEncoder: () => encoder }
  } as unknown as TgpuRoot;
  const generate = vi.fn();
  const cache = createDisplayCache(root, {} as ReturnType<TgpuRoot['createSampler']>, generate);
  return { cache, generate, encoder, queue, device: root.device };
}

import type { TgpuRoot } from 'typegpu';
import { expect, it, vi } from 'vitest';
import { TILE_SIZE } from '../brush';
import { createStrokeScratch, destroyStrokeScratch, scratchBytes } from './tileTextures';

it('allocates only the base and mask for ABR, including during accounting and disposal', () => {
  const { root, textures } = textureRoot();
  const scratch = createStrokeScratch(root);
  expect(scratchBytes(scratch)).toBe(4 * TILE_SIZE ** 2);
  expect(scratch.mask).toBe(scratch.mask);
  expect(scratchBytes(scratch)).toBe(8 * TILE_SIZE ** 2);
  destroyStrokeScratch(scratch);
  expect(textures.map(texture => texture.format)).toEqual(['rgba8unorm', 'rgba8unorm']);
  for (const texture of textures) {
    expect(texture.destroy).toHaveBeenCalledOnce();
  }
});

it('shares one coverage view across round and ribbon strokes and supports switching to ABR', () => {
  const { root, textures } = textureRoot();
  const scratch = createStrokeScratch(root);
  expect(scratch.transmittanceRender).toBe(scratch.transmittanceRender);
  expect(scratch.transmittance).toBe(textures[1]);
  expect(textures[1]!.createView).toHaveBeenCalledOnce();
  expect(scratchBytes(scratch)).toBe(6 * TILE_SIZE ** 2);
  expect(scratch.mask).toBe(textures[2]);
  expect(scratchBytes(scratch)).toBe(10 * TILE_SIZE ** 2);
  destroyStrokeScratch(scratch);
  expect(textures.map(texture => texture.format)).toEqual(['rgba8unorm', 'r16float', 'rgba8unorm']);
  for (const texture of textures) {
    expect(texture.destroy).toHaveBeenCalledOnce();
  }
});

function textureRoot() {
  const textures: ReturnType<typeof fakeTexture>[] = [];
  function createTexture({ format }: { format: string }) {
    const texture = fakeTexture(format);
    textures.push(texture);
    return texture;
  }

  return { root: { createTexture, unwrap: (texture: unknown) => texture } as unknown as TgpuRoot, textures };
}

function fakeTexture(format: string) {
  return { format, $usage: vi.fn().mockReturnThis(), createView: vi.fn(() => ({})), destroy: vi.fn() };
}

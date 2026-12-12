import { commandBatch } from '@app-game/paint-gpu/commandBatch';
import type { TgpuRoot } from 'typegpu';
import { expect, it, vi } from 'vitest';
import { TILE_SIZE } from '../brush';
import { packTile, TILE_BYTES } from '../tilePixels';
import { createStrokeScratch, destroyStrokeScratch, replacePixels, scratchBytes } from './tileTextures';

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

it('clears recycled empty tiles in the current batch and uploads nonempty packets', () => {
  const view = {};
  const texture = { createView: () => view } as unknown as GPUTexture;
  const beginRenderPass = vi.fn(() => ({ end: vi.fn() }));
  const writeTexture = vi.fn();
  const device = {
    queue: { writeTexture, submit: vi.fn() },
    createCommandEncoder: () => ({ beginRenderPass, finish: vi.fn() })
  } as unknown as GPUDevice;
  const commands = commandBatch(device);
  replacePixels(device, texture, packTile(new Uint8Array(TILE_BYTES)), commands);
  expect(beginRenderPass).toHaveBeenCalledWith({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }] });
  expect(writeTexture).not.toHaveBeenCalled();
  commands.flush();

  const ink = new Uint8Array(TILE_BYTES);
  ink[3] = 255;
  replacePixels(device, texture, packTile(ink), commands);
  expect(writeTexture).toHaveBeenCalledOnce();
  expect(writeTexture.mock.calls[0]![1][3]).toBe(255);
  expect(beginRenderPass).toHaveBeenCalledOnce();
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

import { expect, it, vi } from 'vitest';
import type { Layer } from '../document';
import { createFrameLayerDraw } from './frameLayerDraw';

it('presents resident ink without promoting tiles in viewport order or waiting for older snapshots', async () => {
  const layer: Layer = {
    id: 'ink', name: 'Ink', visible: true, opacity: 1, blend: 'normal', tiles: new Map()
  };
  const stroke = {
    current: { layer },
    tiles: new Map([['ink/0,0', {}], ['ink/1,0', {}]]),
    tail: new Map()
  };
  const pipeline = {};
  const pass = { setPipeline: vi.fn(), setBindGroup: vi.fn(), draw: vi.fn(), setScissorRect: vi.fn(), end: vi.fn() };
  const tile = () => ({ camera: { write: vi.fn() }, viewGroup: {} });
  const first = tile();
  const second = tile();
  let smooth = false;
  const residency = { get: vi.fn((id: string) => id === 'ink/0,0' ? first : second), ensure: vi.fn(), awaitSnapshots: vi.fn() };
  const stats = { sourceTileDraws: 0, previewTileDraws: 0 };
  type Inputs = Parameters<typeof createFrameLayerDraw>;
  const sources = createFrameLayerDraw(
    { createRenderPipeline: () => pipeline, unwrap: (value: unknown) => value } as unknown as Inputs[0],
    { stroke, residency, floating: { layerId: () => undefined }, smoothPixels: () => smooth } as unknown as Inputs[1],
    {},
    stats
  );
  const size = { width: 512, height: 256 };
  const frame = (x = 256) => sources(
    { encoder: () => ({ beginRenderPass: () => pass }) } as unknown as Parameters<typeof sources>[0],
    size as Parameters<typeof sources>[1],
    { x: 0, y: 0, ...size },
    { x, y: 128, zoom: 1, angle: 0, mirrored: false },
    size, 1, false, undefined, false
  );

  expect(await frame().drawLayer(layer)).toBe(true);
  expect(stats.previewTileDraws).toBe(2);
  expect(pass.setPipeline).toHaveBeenCalledExactlyOnceWith(pipeline);
  expect(pass.setBindGroup.mock.calls).toEqual([[0, first.viewGroup], [0, second.viewGroup]]);
  expect(pass.draw).toHaveBeenCalledTimes(2);
  expect(residency.ensure).not.toHaveBeenCalled();
  expect(residency.awaitSnapshots).not.toHaveBeenCalled();

  await frame().drawLayer(layer);
  expect(first.camera.write).toHaveBeenCalledOnce();
  expect(second.camera.write).toHaveBeenCalledOnce();

  await frame(250).drawLayer(layer);
  expect(first.camera.write).toHaveBeenCalledTimes(2);
  smooth = true;
  await frame(250).drawLayer(layer);
  expect(first.camera.write).toHaveBeenCalledTimes(3);
  expect(first.camera.write).toHaveBeenLastCalledWith(expect.objectContaining({ sharp: 0 }));

  residency.get.mockReturnValue(first);
  await frame(250).drawLayer(layer);
  expect(first.camera.write).toHaveBeenCalledTimes(4);
});

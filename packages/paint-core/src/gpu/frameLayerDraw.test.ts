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
  const pipeline = { with: vi.fn().mockReturnThis(), draw: vi.fn() };
  const pass = { setScissorRect: vi.fn(), end: vi.fn() };
  const resident = { camera: { write: vi.fn() }, viewGroup: {} };
  const residency = { get: vi.fn(() => resident), ensure: vi.fn(), awaitSnapshots: vi.fn() };
  const stats = { sourceTileDraws: 0, previewTileDraws: 0 };
  type Inputs = Parameters<typeof createFrameLayerDraw>;
  const sources = createFrameLayerDraw(
    { createRenderPipeline: () => pipeline } as unknown as Inputs[0],
    { stroke, residency, floating: { layerId: () => undefined }, smoothPixels: () => false } as unknown as Inputs[1],
    {},
    stats
  );
  const size = { width: 512, height: 256 };
  const frame = sources(
    { encoder: () => ({ beginRenderPass: () => pass }) } as unknown as Parameters<typeof sources>[0],
    size as Parameters<typeof sources>[1],
    { x: 0, y: 0, ...size },
    { x: 256, y: 128, zoom: 1, angle: 0, mirrored: false },
    size, 1, false, undefined, false
  );

  expect(await frame.drawLayer(layer)).toBe(true);
  expect(stats.previewTileDraws).toBe(2);
  expect(pipeline.draw).toHaveBeenCalledTimes(2);
  expect(residency.ensure).not.toHaveBeenCalled();
  expect(residency.awaitSnapshots).not.toHaveBeenCalled();
});

import { expect, it } from 'vitest';
import type { DocumentNode, Layer, LayerGroup } from './document';
import { newMask } from './layerMask';
import { layersAt } from './layersAt';
import { TILE_BYTES, type TileData } from './tilePixels';

it('lists the layers painted at a place, topmost first, whatever covers them', async () => {
  const nodes = [layer('paper'), layer('sky', { from: 100 }), layer('rocks')];
  expect(await layersAt(nodes, at(10), read)).toEqual(['rocks', 'paper']);
  expect(await layersAt(nodes, at(150), read)).toEqual(['rocks', 'sky', 'paper']);
});

it('reaches a thin line beside the place', async () => {
  const nodes = [layer('line', { from: 50, to: 51 })];
  expect(await layersAt(nodes, { left: 46.5, top: 46.5, width: 3, height: 3 }, read)).toEqual([]);
  expect(await layersAt(nodes, { left: 47.5, top: 47.5, width: 6, height: 6 }, read)).toEqual(['line']);
});

it('looks at a large area on a grid across tiles', async () => {
  const nodes = [layer('line', { from: 150 })];
  expect(await layersAt(nodes, { left: -1000, top: -1000, width: 2000, height: 2000 }, read)).toEqual(['line']);
});

it('leaves out what does not show there: hidden, faded, masked, clipped away or inside such a folder', async () => {
  const mask = { ...newMask('mask'), outside: 0 };
  const folder = (id: string, patch: Partial<LayerGroup>): LayerGroup => ({
    kind: 'group', id, name: id, visible: true, opacity: 1, blend: 'pass-through', ...patch
  });
  const nodes: DocumentNode[] = [
    layer('base', { from: 100 }),
    layer('clipped', { clipping: true }),
    layer('hidden', { visible: false }),
    layer('faded', { opacity: 0.02 }),
    layer('masked', { mask }),
    layer('disabled mask', { mask: { ...mask, id: 'off', enabled: false } }),
    layer('in hidden', { parentId: 'hidden folder' }),
    folder('hidden folder', { visible: false }),
    layer('in masked', { parentId: 'masked folder' }),
    folder('masked folder', { mask: { ...mask, id: 'folder mask' } })
  ];
  expect(await layersAt(nodes, at(10), read)).toEqual(['disabled mask']);
  expect(await layersAt(nodes, at(150), read)).toEqual(['disabled mask', 'clipped', 'base']);
});

/** One document pixel on the diagonal. */
const at = (place: number) => ({ left: place, top: place, width: 1, height: 1 });

const read = async (tile: TileData) => tile as Uint8Array;

/** A layer painted opaque in the columns `from` to `to` of the first tile. */
function layer(id: string, { from = 0, to = 256, ...patch }: Partial<Layer> & { from?: number; to?: number } = {}): Layer {
  const pixels = new Uint8Array(TILE_BYTES);
  for (let y = 0; y < 256; y++) {
    pixels.fill(255, (y * 256 + from) * 4, (y * 256 + to) * 4);
  }

  return { id, name: id, visible: true, opacity: 1, blend: 'normal', tiles: new Map([['0,0', pixels]]), ...patch };
}

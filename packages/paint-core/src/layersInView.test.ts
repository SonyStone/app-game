import { expect, it } from 'vitest';
import { createDocument } from './document';
import { listLiveTiles } from './liveDrawing';
import { defaultCamera } from './camera';
import { layersInRect, layersInView } from './layersInView';

it('finds the layers with tiles in the view, by their tile keys rather than their extent', () => {
  const layer = (id: string, keys: string[]) => ({ id, tiles: new Map(keys.map((key) => [key, new Uint8Array(0)])) });
  const layers = [
    layer('here', ['0,0']),
    // Two drawings far apart on either side of the view, none in it.
    layer('around', ['-40,0', '40,0']),
    layer('empty', []),
    layer(
      'dense',
      Array.from({ length: 400 }, (_, index) => `${(index % 20) - 10},${Math.floor(index / 20) - 10}`)
    )
  ];
  const size = { width: 800, height: 600 };
  expect(layersInView(layers, defaultCamera(), size)).toEqual(['here', 'dense']);
  expect(layersInView(layers, { ...defaultCamera(), x: 40 * 256 + 128 }, size)).toEqual(['around']);
  expect(layersInView(layers, { ...defaultCamera(), zoom: 0.02 }, size)).toEqual(['here', 'around', 'dense']);
});

it('excludes tiles touching an exclusive edge and empty rectangles', () => {
  const layers = [{ id: 'edge', tiles: new Map([['1,0', new Uint8Array()]]) }];
  expect(layersInRect(layers, { left: 0, top: 0, width: 256, height: 256 })).toEqual([]);
  expect(layersInRect(layers, { left: 257, top: 0, width: 0, height: 1 })).toEqual([]);
});

it('keeps the on-screen tile when a live listing has one slot', () => {
  const doc = createDocument();
  const version = { storageId: 'paint', byteLength: 4 };
  doc.active.tiles.set('1,0', version);
  doc.active.tiles.set('0,0', version);
  const drawing = { layers: doc.layers, nodes: doc.nodes, activeId: doc.activeId, linearBlending: true };
  const region = { left: 0, top: 0, width: 256, height: 256 };
  const list = (rect: typeof region) => listLiveTiles(drawing, rect, () => version, 1).listing;
  expect(list(region)).toMatchObject({ tiles: [{ key: '0,0' }], truncated: false });
  expect(list({ ...region, left: 1, width: 0 }).tiles).toEqual([]);
});

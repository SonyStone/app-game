import { describe, expect, it } from 'vitest';
import { debugLayerTileHashes } from './debugDocument';
import type { PixelProvenance, Rgba8 } from './debugProtocol';
import { createDocument, TILE_BYTES, type BlendMode } from './document';
import { MASK_TILE_PIXELS, packMaskTile } from './layerMask';
import { composeStack, quantized, tileSources } from './layerStack';
import { inspectPixel, replayPixelRepro } from './pixelProvenance';
import type { TileData } from './tilePixels';

type Doc = ReturnType<typeof createDocument>;

describe('inspectPixel', () => {
  it('lists every layer bottom to top with its stored pixel and the running composite', async () => {
    const doc = createDocument();
    const base = doc.activeId;
    fill(doc, base, [200, 100, 50, 255]);
    const top = addLayer(doc, 'Top');
    fill(doc, top, [100, 0, 0, 128]);
    doc.changeLayer({ type: 'update', id: top, patch: { opacity: 0.5 } });

    const result = await inspect(doc, 10, 20);

    expect(result.inBounds).toBe(true);
    expect(result.tile).toEqual({ tx: 0, ty: 0, lx: 10, ly: 20 });
    expect(result.layers.map(({ layerId, kind, rawRgba, drawn }) => [layerId, kind, rawRgba, drawn])).toEqual([
      [base, 'raster', [200, 100, 50, 255], true],
      [top, 'raster', [100, 0, 0, 128], true]
    ]);
    expect(result.layers[0]).toMatchObject({
      effectiveRgba: [200, 100, 50, 255], compositedRgba: [200, 100, 50, 255], opacity: 1, blendMode: 'normal'
    });
    // Premultiplied (100, 0, 0, 128) at half opacity over the opaque base: base × (1 − 0.25) + source × 0.5.
    expect(result.layers[1]).toMatchObject({ effectiveRgba: [50, 0, 0, 64], opacity: 0.5 });
    expect(result.layers[1]!.compositedRgba).toEqual(result.finalRgba);
    expect(result.finalRgba).toEqual(await reference(doc, 10, 20));
    expect(result.revision).toBe(doc.revision);
    expect(result.documentHash).toBe('hash');
    expect(result.transient).toBeNull();
  });

  it('matches the tile compositor in every blend mode, in encoded and linear blending', async () => {
    for (const linear of [false, true]) {
      for (const blend of ['normal', 'multiply', 'screen', 'overlay'] as const satisfies readonly BlendMode[]) {
        const doc = createDocument();
        doc.setLinearBlending(linear);
        fill(doc, doc.activeId, [180, 90, 30, 255]);
        const upper = addLayer(doc, blend);
        fill(doc, upper, [60, 120, 200, 200]);
        doc.changeLayer({ type: 'update', id: upper, patch: { blend, opacity: 0.8 } });

        const result = await inspect(doc, 3, 4);

        expect(result.finalRgba, `${blend} ${linear ? 'linear' : 'encoded'}`).toEqual(await reference(doc, 3, 4));
        expect(result.layers[1]).toMatchObject({ blendMode: blend, drawn: true });
      }
    }

    // Multiply of two opaque colors in encoded sRGB is the channel product.
    const doc = createDocument();
    doc.setLinearBlending(false);
    fill(doc, doc.activeId, [200, 100, 50, 255]);
    const upper = addLayer(doc, 'Multiply');
    fill(doc, upper, [128, 128, 128, 255]);
    doc.changeLayer({ type: 'update', id: upper, patch: { blend: 'multiply' } });
    expect((await inspect(doc, 0, 0)).finalRgba).toEqual([100, 50, 25, 255]);
  });

  it('reports hidden layers as skipped, leaving the composite of the layers below', async () => {
    const doc = createDocument();
    const base = doc.activeId;
    fill(doc, base, [10, 20, 30, 255]);
    const hidden = addLayer(doc, 'Hidden');
    fill(doc, hidden, [250, 0, 0, 255]);
    doc.changeLayer({ type: 'update', id: hidden, patch: { visible: false } });

    const result = await inspect(doc, 1, 1);

    expect(result.finalRgba).toEqual([10, 20, 30, 255]);
    expect(result.layers[1]).toMatchObject({
      rawRgba: [250, 0, 0, 255], visible: false, shown: false, drawn: false,
      effectiveRgba: [0, 0, 0, 0], compositedRgba: [10, 20, 30, 255]
    });
  });

  it('scales a layer by its enabled mask, inverted or not, and ignores a disabled one', async () => {
    const doc = createDocument();
    const layer = doc.activeId;
    fill(doc, layer, [200, 100, 50, 255]);
    doc.changeLayer({ type: 'add-mask', id: layer });
    const mask = doc.node(layer)!.mask!;
    const stored = new Uint8Array(MASK_TILE_PIXELS).fill(255);
    stored[5 * 256 + 7] = 100;
    doc.commit([{ layerId: mask.id, key: '0,0', before: undefined, after: packMaskTile(stored) }]);

    const masked = await inspect(doc, 7, 5);
    expect(masked.layers[0]).toMatchObject({ maskId: mask.id, maskAlpha: 100, effectiveRgba: [78, 39, 20, 100] });
    expect(masked.finalRgba).toEqual(await reference(doc, 7, 5));
    expect(masked.layers[0]!.maskTileHash).toBe((await hashes(doc))[mask.id]!['0,0']);
    expect((await inspect(doc, 8, 5)).layers[0]!.maskAlpha).toBe(255);

    doc.changeLayer({ type: 'update-mask', id: layer, patch: { inverted: true } });
    expect((await inspect(doc, 7, 5)).layers[0]!.maskAlpha).toBe(155);
    expect((await inspect(doc, 7, 5)).finalRgba).toEqual(await reference(doc, 7, 5));

    doc.changeLayer({ type: 'update-mask', id: layer, patch: { enabled: false } });
    const disabled = await inspect(doc, 7, 5);
    expect(disabled.layers[0]).toMatchObject({ maskAlpha: null, effectiveRgba: [200, 100, 50, 255] });
    expect(disabled.finalRgba).toEqual([200, 100, 50, 255]);
  });

  it('multiplies a clipped layer by the alpha of its clipping base', async () => {
    const doc = createDocument();
    const base = doc.activeId;
    fill(doc, base, [0, 0, 200, 128]);
    const clipped = addLayer(doc, 'Clipped');
    fill(doc, clipped, [200, 0, 0, 255]);
    doc.changeLayer({ type: 'update', id: clipped, patch: { clipping: true } });

    const covered = await inspect(doc, 9, 9);
    expect(covered.layers[1]).toMatchObject({ clippingBaseId: base, effectiveRgba: [100, 0, 0, 128] });
    expect(covered.finalRgba).toEqual(await reference(doc, 9, 9));

    // Past the base's own tile the base is transparent, so the clipped layer shows nothing there.
    fillAt(doc, clipped, '1,0', [200, 0, 0, 255]);
    const uncovered = await inspect(doc, 256 + 4, 4);
    expect(uncovered.layers[1]).toMatchObject({ clippingBaseId: base, effectiveRgba: [0, 0, 0, 0] });
    expect(uncovered.finalRgba).toEqual([0, 0, 0, 0]);
  });

  it('shows folders as entries after their children, composited on their own unless Pass Through', async () => {
    const doc = createDocument();
    const base = doc.activeId;
    fill(doc, base, [200, 200, 200, 255]);
    doc.changeLayer({ type: 'add-group' });
    const folder = doc.activeId;
    const inner = addLayer(doc, 'Inner', { type: 'add', place: { parentId: folder, side: 'above' } });
    fill(doc, inner, [100, 50, 0, 255]);
    doc.changeLayer({ type: 'update', id: folder, patch: { blend: 'multiply', opacity: 0.5 } });

    const isolated = await inspect(doc, 2, 2);

    expect(isolated.layers.map((layer) => [layer.layerId, layer.kind, layer.parentId])).toEqual([
      [base, 'raster', null], [inner, 'raster', folder], [folder, 'group', null]
    ]);
    // Inside the isolated folder the layer composites onto transparency; the folder multiplies once, at half strength.
    expect(isolated.layers[1]).toMatchObject({ effectiveRgba: [100, 50, 0, 255], compositedRgba: [100, 50, 0, 255] });
    expect(isolated.layers[2]).toMatchObject({
      kind: 'group', rawRgba: null, tileHash: null, blendMode: 'multiply', opacity: 0.5, drawn: true,
      effectiveRgba: [50, 25, 0, 128]
    });
    expect(isolated.layers[2]!.compositedRgba).toEqual(isolated.finalRgba);
    expect(isolated.finalRgba).toEqual(await reference(doc, 2, 2));

    doc.changeLayer({ type: 'update', id: folder, patch: { blend: 'pass-through', opacity: 1 } });
    const passThrough = await inspect(doc, 2, 2);
    expect(passThrough.layers[2]).toMatchObject({ blendMode: 'pass-through', effectiveRgba: [0, 0, 0, 0], drawn: true });
    expect(passThrough.finalRgba).toEqual([100, 50, 0, 255]);
    expect(passThrough.finalRgba).toEqual(await reference(doc, 2, 2));

    doc.changeLayer({ type: 'update', id: folder, patch: { visible: false } });
    const hidden = await inspect(doc, 2, 2);
    expect(hidden.layers[1]).toMatchObject({ visible: true, shown: false, drawn: false });
    expect(hidden.layers[2]).toMatchObject({ shown: false, drawn: false });
    expect(hidden.finalRgba).toEqual([200, 200, 200, 255]);
  });

  it('reports the tile of negative coordinates and the hash of the tile that holds the pixel', async () => {
    const doc = createDocument();
    const layer = doc.activeId;
    fillAt(doc, layer, '-1,-1', [9, 8, 7, 255]);

    const result = await inspect(doc, -1, -1);

    expect(result.tile).toEqual({ tx: -1, ty: -1, lx: 255, ly: 255 });
    expect(result.layers[0]).toMatchObject({ rawRgba: [9, 8, 7, 255], tileHash: (await hashes(doc))[layer]!['-1,-1'] });
    expect((await inspect(doc, 0, 0)).layers[0]).toMatchObject({ rawRgba: [0, 0, 0, 0], tileHash: null });
  });

  it('answers a pixel beyond the addressable range without reading anything, and rejects fractions', async () => {
    const doc = createDocument();
    fill(doc, doc.activeId, [1, 2, 3, 255]);

    const far = await inspect(doc, 2 ** 60, 0);

    expect(far.inBounds).toBe(false);
    expect(far.layers).toEqual([]);
    expect(far.finalRgba).toEqual([0, 0, 0, 0]);
    await expect(inspect(doc, 1.5, 0)).rejects.toThrow('integer');
    await expect(inspect(doc, Number.NaN, 0)).rejects.toThrow('integer');
  });

  it('carries the transient state it was given', async () => {
    const doc = createDocument();
    const transient = { transaction: { opId: 4, kind: 'stroke' }, drawing: true, editingSelection: false };
    expect((await inspect(doc, 0, 0, transient)).transient).toEqual(transient);
  });

  it('gives a repro that replays to the same pixel, also after a JSON round trip', async () => {
    const doc = createDocument();
    const base = doc.activeId;
    fill(doc, base, [200, 100, 50, 255]);
    doc.changeLayer({ type: 'add-group' });
    const folder = doc.activeId;
    const inner = addLayer(doc, 'Inner', { type: 'add', place: { parentId: folder, side: 'above' } });
    fill(doc, inner, [20, 160, 90, 180]);
    doc.changeLayer({ type: 'update', id: inner, patch: { blend: 'overlay', opacity: 0.7 } });
    doc.changeLayer({ type: 'update', id: folder, patch: { blend: 'screen' } });
    const clipped = addLayer(doc, 'Clipped', { type: 'add', place: { parentId: folder, side: 'above' } });
    fill(doc, clipped, [255, 255, 0, 255]);
    doc.changeLayer({ type: 'update', id: clipped, patch: { clipping: true } });
    doc.changeLayer({ type: 'add-mask', id: clipped });
    doc.commit([{
      layerId: doc.node(clipped)!.mask!.id, key: '0,0', before: undefined,
      after: packMaskTile(new Uint8Array(MASK_TILE_PIXELS).fill(90))
    }]);

    const { repro, finalRgba } = await inspect(doc, 33, 44);
    const bundle = JSON.parse(JSON.stringify(repro)) as typeof repro;

    expect(bundle).toMatchObject({
      format: 'paint-pixel-repro', version: 1, point: { x: 33, y: 44 }, tile: { tx: 0, ty: 0, lx: 33, ly: 44 },
      document: { extent: 'unbounded', tileSize: 256, linearBlending: doc.linearBlending() }
    });
    expect(bundle.layers.map((layer) => layer.name)).toEqual(doc.nodes.map((node) => node.name));
    expect(await replayPixelRepro(bundle)).toEqual(finalRgba);
    expect(finalRgba).toEqual(await reference(doc, 33, 44));
  });
});

function inspect(doc: Doc, x: number, y: number, transient: PixelProvenance['transient'] = null) {
  return inspectPixel(
    { nodes: doc.nodes, linearBlending: doc.linearBlending(), revision: doc.revision, documentHash: 'hash', transient },
    { x, y },
    load
  );
}

async function load(tile: TileData) {
  return tile as Uint8Array;
}

async function hashes(doc: Doc) {
  return debugLayerTileHashes(doc.nodes, load);
}

/** The pixel of the whole-tile composite the display and exports use, at (x, y) of tile 0,0. */
async function reference(doc: Doc, x: number, y: number): Promise<Rgba8> {
  const sources = tileSources('0,0', (data) => data as Uint8Array);
  const image = await composeStack(
    doc.layers, TILE_BYTES / 4, sources.read, doc.linearBlending(), undefined, sources.readMask
  );
  const index = (y * 256 + x) * 4;
  return [...quantized(image.subarray(index, index + 4))] as Rgba8;
}

function addLayer(doc: Doc, name: string, place?: Parameters<Doc['changeLayer']>[0] & { type: 'add' }) {
  doc.changeLayer(place ?? { type: 'add' });
  doc.changeLayer({ type: 'update', id: doc.activeId, patch: { name } });
  return doc.activeId;
}

/** Fills tile 0,0 of `layerId` with the premultiplied RGBA8 pixel `rgba`. */
function fill(doc: Doc, layerId: string, rgba: Rgba8) {
  fillAt(doc, layerId, '0,0', rgba);
}

function fillAt(doc: Doc, layerId: string, key: string, rgba: Rgba8) {
  const pixels = new Uint8Array(TILE_BYTES);
  for (let index = 0; index < TILE_BYTES; index += 4) {
    pixels.set(rgba, index);
  }

  doc.commit([{ layerId, key, before: doc.node(layerId) && (doc.node(layerId) as { tiles: Map<string, TileData> }).tiles.get(key), after: pixels }]);
}

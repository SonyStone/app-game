import { createEffectCoverage } from './effectCoverage';
import type { LayerEffect } from './layerEffects';
import { describe, expect, it } from 'vitest';
import { debugLayerTileHashes } from './debugDocument';
import type { PixelProvenance, Rgba8 } from './debugProtocol';
import { adjustmentTable, newAdjustmentSettings, type AdjustmentSettings } from './adjustments';
import { createDocument, TILE_BYTES, type BlendMode, type DocumentNode, type Layer } from './document';
import { MASK_TILE_PIXELS, packMaskTile } from './layerMask';
import { composeStack, quantized, tileSources, type HalfRounding } from './layerStack';
import { checkPixelPoint, deviceHalfRounding, inspectPixel, replayPixelRepro } from './pixelProvenance';
import { packTile, type TileData } from './tilePixels';
import { tileHash } from './tileHash';

type Doc = ReturnType<typeof createDocument>;

describe('deviceHalfRounding', () => {
  it('reports what the device measures', async () => {
    expect(await deviceHalfRounding(async () => 'toward-zero' as const)).toEqual({
      halfRounding: 'toward-zero', halfRoundingAssumed: false
    });
  });

  it('assumes nearest even, and says so, when there is no device to measure or the measurement fails', async () => {
    const assumed = { halfRounding: 'nearest-even', halfRoundingAssumed: true };

    expect(await deviceHalfRounding(undefined)).toEqual(assumed);
    expect(await deviceHalfRounding(() => undefined)).toEqual(assumed);
    expect(await deviceHalfRounding(() => Promise.reject(new Error('Device is lost.')))).toEqual(assumed);
    expect(await deviceHalfRounding(() => { throw new Error('Device is destroyed.'); })).toEqual(assumed);
  });

  it('is recorded in the repro and replays with the rounding it names', async () => {
    const doc = createDocument();
    fill(doc, doc.activeId, [37, 91, 203, 255]);
    const assumed = await inspectPixel(
      { nodes: doc.nodes, linearBlending: false, ...(await deviceHalfRounding(undefined)), revision: 0, documentHash: 'h', transient: null },
      { x: 1, y: 1 },
      load
    );

    expect(assumed.repro.document).toMatchObject({ halfRounding: 'nearest-even', halfRoundingAssumed: true });
    expect((await inspect(doc, 1, 1)).repro.document.halfRoundingAssumed).toBe(false);
    expect(await replayPixelRepro(assumed.repro)).toEqual(assumed.finalRgba);
  });
});

describe('inspectPixel', () => {
  it('recolors through adjustments as the canvas does, and replays them from the repro alone', async () => {
    const doc = createDocument();
    fill(doc, doc.activeId, [40, 80, 160, 255]);
    const settings: AdjustmentSettings = { ...newAdjustmentSettings('hueSaturation'), master: [-120, -40, 10] } as AdjustmentSettings;
    const table = await adjustmentTable(settings);
    const [base] = doc.layers;
    const adjusted = (adjustmentSettings?: AdjustmentSettings): DocumentNode[] => [
      base!,
      { ...base!, id: 'hue', name: 'Hue/Saturation', tiles: new Map(), adjustment: table, adjustmentSettings }
    ];
    const probe = (nodes: DocumentNode[]) =>
      inspectPixel(
        { nodes, linearBlending: false, halfRounding: 'nearest-even', revision: 0, documentHash: 'h', transient: null },
        { x: 3, y: 3 },
        load
      );
    const expected = quantized(
      await composeStack(adjusted(settings) as Layer[], 1, async (layer) => (layer.id === base!.id ? Uint8Array.of(40, 80, 160, 255) : undefined), false)
    );

    const editable = await probe(adjusted(settings));
    expect(editable.finalRgba).toEqual([...expected]);
    expect(editable.finalRgba).not.toEqual([40, 80, 160, 255]);
    expect(editable.repro.layers[1]!.adjustment).toEqual({ settings });
    // An adjustment of Photoshop's that Paint cannot edit has only its table.
    const foreign = await probe(adjusted());
    for (const { repro } of [editable, foreign]) {
      expect(await replayPixelRepro(JSON.parse(JSON.stringify(repro)))).toEqual([...expected]);
    }
  });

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
        // The exact 32-bit composite differs from the screen's storage by rounding at most.
        const exact = await reference(doc, 3, 4, {});
        expect(Math.max(...result.finalRgba.map((value, index) => Math.abs(value - exact[index]!)))).toBeLessThanOrEqual(1);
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

  it('composites as the screen stores it: a masked clipping base rounds to 8 bits and levels to 16-bit floats', async () => {
    // Base alpha 100 under mask coverage 1 is below half an 8-bit level, so the screen's clipping base is empty.
    const doc = createDocument();
    const base = doc.activeId;
    fill(doc, base, [0, 0, 0, 100]);
    doc.changeLayer({ type: 'add-mask', id: base });
    doc.commit([{
      layerId: doc.node(base)!.mask!.id, key: '0,0', before: undefined,
      after: packMaskTile(new Uint8Array(MASK_TILE_PIXELS).fill(1))
    }]);
    const clipped = addLayer(doc, 'Clipped');
    fill(doc, clipped, [0, 0, 0, 255]);
    doc.changeLayer({ type: 'update', id: clipped, patch: { clipping: true } });
    // Blending apart, the clipped layer adds its own alpha to the base's.
    doc.replace(
      doc.nodes.map((node) => (node.id === base ? { ...node, clipsApart: true as const } : node)),
      base,
      doc.linearBlending()
    );

    const result = await inspect(doc, 6, 6);

    expect(result.finalRgba).toEqual([0, 0, 0, 0]);
    expect(result.layers[1]).toMatchObject({ effectiveRgba: [0, 0, 0, 0], compositedRgba: [0, 0, 0, 0] });
    expect(result.finalRgba).toEqual(await reference(doc, 6, 6));
    expect(await reference(doc, 6, 6, {})).toEqual([0, 0, 0, 1]);
  });

  it('explains a pixel that a layer effect paints beside its layer', async () => {
    const doc = createDocument();
    const id = doc.activeId;
    fill(doc, id, [0, 0, 0, 255]);
    const effect = {
      kind: 'dropShadow', blend: 'normal', opacity: 1, color: [200, 100, 0], angle: 90, globalLight: false, distance: 20,
      spread: 0, size: 0, noise: 0, smoothContour: false, knockedOut: true
    } satisfies LayerEffect;
    doc.replace([{ ...doc.nodes[0]!, effects: [effect] }], id, doc.linearBlending());
    const { coverage } = await createEffectCoverage(load).update(doc.nodes, doc.linearBlending());
    doc.setEffectCoverage(coverage);

    const result = await inspectPixel(
      {
        nodes: doc.nodes, effectCoverage: coverage, linearBlending: doc.linearBlending(), halfRounding: 'nearest-even',
        revision: 0, documentHash: 'hash', transient: null
      },
      { x: 5, y: 260 },
      load
    );
    expect(result.finalRgba).toEqual([200, 100, 0, 255]);
    expect(result.repro.layers[0]!.effects).toEqual([{ effect, coverage: 255 }]);
    expect(await replayPixelRepro(result.repro)).toEqual(result.finalRgba);
  });

  it('rounds levels as the device does, and a repro replays with the same rounding', async () => {
    const doc = createDocument();
    fill(doc, doc.activeId, [37, 91, 203, 255]);
    const layer = addLayer(doc, 'Glaze');
    fill(doc, layer, [90, 30, 60, 101]);
    doc.changeLayer({ type: 'update', id: layer, patch: { opacity: 0.37 } });
    const upper = addLayer(doc, 'Mist');
    fill(doc, upper, [60, 70, 80, 57]);
    doc.changeLayer({ type: 'update', id: upper, patch: { opacity: 0.61, blend: 'screen' } });

    const nearest = await inspect(doc, 4, 4);
    const truncated = await inspect(doc, 4, 4, null, 'toward-zero');

    expect(nearest.repro.document.halfRounding).toBe('nearest-even');
    expect(truncated.repro.document.halfRounding).toBe('toward-zero');
    expect(truncated.finalRgba).toEqual(await reference(doc, 4, 4, { gpuStorage: { halfRounding: 'toward-zero' } }));
    expect(await replayPixelRepro(JSON.parse(JSON.stringify(truncated.repro)))).toEqual(truncated.finalRgba);
    expect(await replayPixelRepro(nearest.repro)).toEqual(nearest.finalRgba);
  });

  it('shows a fading Pass Through folder that draws nothing as adding nothing over the backdrop', async () => {
    const doc = createDocument();
    fill(doc, doc.activeId, [255, 0, 0, 255]);
    doc.changeLayer({ type: 'add-group' });
    const folder = doc.activeId;
    doc.changeLayer({ type: 'update', id: folder, patch: { blend: 'pass-through', opacity: 0.5 } });
    addLayer(doc, 'Blank', { type: 'add', place: { parentId: folder, side: 'above' } });

    const result = await inspect(doc, 3, 3);

    expect(result.layers[2]).toMatchObject({
      layerId: folder, drawn: false, effectiveRgba: [0, 0, 0, 0], compositedRgba: [255, 0, 0, 255]
    });
    expect(result.finalRgba).toEqual([255, 0, 0, 255]);
  });

  it('gives implicit tiles no hash, as the sparse tile hash report omits them', async () => {
    const doc = createDocument();
    const layer = doc.activeId;
    fillAt(doc, layer, '0,0', [0, 0, 0, 0]);
    fillAt(doc, layer, '1,0', [4, 5, 6, 255]);
    doc.changeLayer({ type: 'add-mask', id: layer });
    const mask = doc.node(layer)!.mask!;
    doc.commit([
      { layerId: mask.id, key: '0,0', before: undefined, after: packMaskTile(new Uint8Array(MASK_TILE_PIXELS).fill(255)) },
      { layerId: mask.id, key: '1,0', before: undefined, after: packMaskTile(new Uint8Array(MASK_TILE_PIXELS).fill(9)) }
    ]);
    const report = await hashes(doc);

    expect(report[layer]).not.toHaveProperty(['0,0']);
    expect(report[mask.id]).not.toHaveProperty(['0,0']);
    const implicit = await inspect(doc, 1, 1);
    expect(implicit.layers[0]).toMatchObject({ rawRgba: [0, 0, 0, 0], tileHash: null, maskTileHash: null });
    const explicit = await inspect(doc, 257, 1);
    expect(explicit.layers[0]).toMatchObject({
      tileHash: report[layer]!['1,0'], maskTileHash: report[mask.id]!['1,0']
    });

    // A version storage lost reads back as the empty packet, which the report omits as well.
    const lost = { storageId: 'lost', byteLength: 4000 };
    (doc.node(layer) as unknown as { tiles: Map<string, TileData> }).tiles.set('2,0', lost);
    const reread = (tile: TileData) => Promise.resolve(tile === lost ? packTile(new Uint8Array(TILE_BYTES)) : (tile as Uint8Array));
    const stored = await inspectPixel(
      { nodes: doc.nodes, linearBlending: false, halfRounding: 'nearest-even', revision: 0, documentHash: 'hash', transient: null },
      { x: 512, y: 0 },
      reread
    );
    expect(stored.layers[0]).toMatchObject({ rawRgba: [0, 0, 0, 0], tileHash: null });
    expect(await debugLayerTileHashes(doc.nodes, reread)).toEqual(report);
  });

  it('reads each stored plane once and rejects a bad point before reading anything', async () => {
    const doc = createDocument();
    const layer = doc.activeId;
    fill(doc, layer, [1, 2, 3, 255]);
    doc.changeLayer({ type: 'add-mask', id: layer });
    const upper = addLayer(doc, 'Upper');
    fill(doc, upper, [9, 9, 9, 255]);
    const reads: TileData[] = [];
    const counting = (tile: TileData) => {
      reads.push(tile);
      return load(tile);
    };
    const nodes = {
      nodes: doc.nodes,
      linearBlending: false,
      halfRounding: 'nearest-even' as const,
      revision: 0,
      documentHash: 'hash',
      transient: null
    };

    await inspectPixel(nodes, { x: 5, y: 5 }, counting);

    // The two rasters each read their tile once; the mask has no tile, so it reads nothing and allocates nothing.
    expect(reads).toEqual([doc.layers.find((node) => node.id === layer)!.tiles.get('0,0'), doc.layers.find((node) => node.id === upper)!.tiles.get('0,0')]);
    reads.length = 0;
    await expect(inspectPixel(nodes, { x: 0.5, y: 5 }, counting)).rejects.toThrow('integer');
    expect(reads).toEqual([]);
    expect(() => checkPixelPoint({ x: 1, y: Number.POSITIVE_INFINITY })).toThrow('integer');
    expect(() => checkPixelPoint({ x: 2 ** 60, y: 0 })).not.toThrow();
  });

  it('takes a pixel and its hash out of a tile before the reader reuses its buffer for the next one', async () => {
    const doc = createDocument();
    const layer = doc.activeId;
    fill(doc, layer, [1, 2, 3, 255]);
    doc.changeLayer({ type: 'add-mask', id: layer });
    doc.commit([{
      layerId: doc.node(layer)!.mask!.id, key: '0,0', before: undefined,
      after: packMaskTile(new Uint8Array(MASK_TILE_PIXELS).fill(90))
    }]);
    // One scratch buffer serves every read, as a tile reader may do: each read overwrites the previous tile's bytes.
    const scratch = new Uint8Array(TILE_BYTES + 16);
    const reuse = async (tile: TileData) => {
      const bytes = tile as Uint8Array;
      scratch.fill(0xee);
      scratch.set(bytes);
      return scratch.subarray(0, bytes.byteLength);
    };

    const reused = await inspectPixel(
      { nodes: doc.nodes, linearBlending: doc.linearBlending(), halfRounding: 'nearest-even', revision: doc.revision, documentHash: 'hash', transient: null },
      { x: 3, y: 3 },
      reuse
    );
    // Inspected second, so the digests cached by the first inspection cannot hide a hash taken from overwritten bytes.
    const expected = await inspect(doc, 3, 3);

    expect(reused.layers).toEqual(expected.layers);
    expect(reused.repro).toEqual(expected.repro);
    // Both inspections share the digest cache, so check the hashes against copies the cache has never seen.
    const node = doc.node(layer) as unknown as { tiles: Map<string, Uint8Array>; mask: { tiles: Map<string, Uint8Array>; outside: number } };
    expect(reused.layers[0]!.tileHash).toBe(tileHash(node.tiles.get('0,0')!.slice()));
    expect(reused.layers[0]!.maskTileHash).toBe(tileHash(node.mask.tiles.get('0,0')!.slice(), node.mask.outside));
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

function inspect(
  doc: Doc,
  x: number,
  y: number,
  transient: PixelProvenance['transient'] = null,
  halfRounding: HalfRounding = 'nearest-even'
) {
  return inspectPixel(
    {
      nodes: doc.nodes,
      linearBlending: doc.linearBlending(),
      halfRounding,
      revision: doc.revision,
      documentHash: 'hash',
      transient
    },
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

/** The pixel of the whole-tile composite at (x, y) of tile 0,0, stored as the screen stores it unless `options` say so. */
async function reference(
  doc: Doc,
  x: number,
  y: number,
  options: Parameters<typeof composeStack>[7] = { gpuStorage: {} }
): Promise<Rgba8> {
  const sources = tileSources('0,0', (data) => data as Uint8Array);
  const image = await composeStack(
    doc.layers, TILE_BYTES / 4, sources.read, doc.linearBlending(), undefined, sources.readMask, undefined, options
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

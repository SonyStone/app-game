import { describe, expect, it, vi } from 'vitest';
import { createDocument, TILE_BYTES } from './document';
import { MASK_TILE_PIXELS, maskCoverage, packMaskTile } from './layerMask';
import { composeStack, halfRound, quantized, roundedToHalf, type ComposeOptions, type StackEvent } from './layerStack';

type Doc = ReturnType<typeof createDocument>;

describe('halfRound', () => {
  it('rounds to the nearest 16-bit float with ties to even, as an independent table of all of them does', () => {
    const table = halfFloats();
    const samples = [
      0, 1, 0.5, 1 / 3, 0.1, 0.999, 1.0004882812, 1.00048828125, 1.00146484375, 2047.5, 2048.5, 4095.5, 65504, 65519,
      65520, 6.1e-5, 6.1035156e-5, 5.96e-8, 2.98e-8, 2.9802322e-8, 2.9802323e-8, 1e-9, 0.00154, 0.00392156862, 0.5009766
    ];
    // Midpoints between neighbours are the ties: they must go to the one with the even fraction.
    for (let index = 1; index < table.length - 1; index += 97) {
      samples.push((table[index]! + table[index + 1]!) / 2, Math.fround((table[index]! + table[index + 1]!) / 2));
    }

    let seed = 12345;
    for (let count = 0; count < 4000; count++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      samples.push(Math.fround((seed / 0xffffffff) * (count % 2 ? 1 : 2 ** -((seed >> 3) % 24))));
    }

    for (const sample of samples) {
      expect(halfRound(sample), `${sample}`).toBe(nearestHalf(table, sample));
      expect(halfRound(-sample), `-${sample}`).toBe(-nearestHalf(table, sample));
    }
  });

  it('truncates towards the nearest 16-bit float below the magnitude when the device does', () => {
    const table = halfFloats();
    for (const sample of [0.1, 0.99999, 1.0007324, 1 + 2 ** -11, 3.14159, 2047.99, 6.1e-5, 5.96e-8, 1e-9, 70000]) {
      const expected = Math.min(65504, Math.max(...table.filter((value) => value <= sample)));
      expect(halfRound(sample, 'toward-zero'), `${sample}`).toBe(sample < 1e-8 ? 0 : expected);
      expect(halfRound(-sample, 'toward-zero')).toBe(-halfRound(sample, 'toward-zero'));
    }

    // 0.75 of a step above 1 is the value `detectHalfRounding` probes with: nearest goes up, truncation stays.
    expect(halfRound(1 + 0.75 * 2 ** -10, 'nearest-even')).toBe(1 + 2 ** -10);
    expect(halfRound(1 + 0.75 * 2 ** -10, 'toward-zero')).toBe(1);
  });

  it('rounds float64 values just below and above every power of two like the 16-bit floats around them', () => {
    const table = halfFloats();
    const samples = [65504, 65519.99999999999, 65520, 65520.00000000001, 1e308, Number.MAX_VALUE];
    for (let exponent = -27; exponent <= 17; exponent++) {
      const power = 2 ** exponent;
      samples.push(power, nextDown(power), nextUp(power), power * (1 - 2 ** -40), power * (1 + 2 ** -40));
      samples.push(power * (1 - 2 ** -11), power * (1 - 2 ** -12), power * (1 - 2 ** -11 - 2 ** -30), power * (1 + 2 ** -11));
    }

    // The subnormal range and the edge between it and the normal one.
    for (let step = 0; step <= 64; step++) {
      samples.push(step * 2 ** -25, nextDown(step * 2 ** -25), nextUp(step * 2 ** -25), (step + 0.5) * 2 ** -24);
    }

    for (const sample of samples.filter((value) => value > 0)) {
      expect(halfRound(sample), `nearest ${sample}`).toBe(nearestHalf(table, sample));
      expect(halfRound(-sample), `nearest -${sample}`).toBe(-nearestHalf(table, sample));
      expect(halfRound(sample, 'toward-zero'), `toward zero ${sample}`).toBe(floorHalf(table, sample));
      expect(halfRound(-sample, 'toward-zero'), `toward zero -${sample}`).toBe(-floorHalf(table, sample));
    }

    // The values the review found: just below 0.25 and below 65536 lost one step to `Math.log2`'s rounding.
    expect(halfRound(0.24999999999999997, 'toward-zero')).toBe(0.25 - 2 ** -13);
    expect(halfRound(65535.99999999999, 'toward-zero')).toBe(65504);
    expect(halfRound(0.24999999999999997)).toBe(0.25);
  });

  it('keeps zero, rounds beyond the range to infinity and rounds an image in place', () => {
    expect(Object.is(halfRound(0), 0)).toBe(true);
    expect(halfRound(70000)).toBe(Infinity);
    expect(halfRound(Number.NaN)).toBeNaN();
    expect(halfRound(Number.NaN, 'toward-zero')).toBeNaN();
    expect(Object.is(halfRound(-0), -0)).toBe(true);
    expect(Object.is(halfRound(-0, 'toward-zero'), -0)).toBe(true);
    expect(halfRound(Infinity, 'toward-zero')).toBe(Infinity);
    expect(halfRound(-Infinity)).toBe(-Infinity);
    expect(halfRound(70000, 'toward-zero')).toBe(65504);
    expect(halfRound(-70000, 'toward-zero')).toBe(-65504);
    expect(halfRound(65504)).toBe(65504);
    const image = Float32Array.of(0.1, 0.5, 1 + 2 ** -12, 0);
    expect(roundedToHalf(image)).toBe(image);
    expect([...image]).toEqual([halfRound(Math.fround(0.1)), 0.5, 1, 0]);
  });
});

describe('composeStack with gpuStorage', () => {
  it('rounds a masked clipping base to 8 bits as the screen does, so almost-hidden bases clip nothing', async () => {
    // Base alpha 100/255 times mask coverage 1/255 is 0.0015, below half a level: the screen's 8-bit base is empty.
    const doc = createDocument();
    const base = doc.activeId;
    fill(doc, base, [0, 0, 0, 100]);
    mask(doc, base, 1);
    const clipped = addLayer(doc);
    fill(doc, clipped, [0, 0, 0, 255]);
    doc.changeLayer({ type: 'update', id: clipped, patch: { clipping: true } });
    // Blending apart, the clipped layer adds its own alpha to the base's.
    doc.replace(
      doc.nodes.map((node) => (node.id === base ? { ...node, clipsApart: true as const } : node)),
      base,
      doc.linearBlending()
    );

    const exact = await compose(doc);
    const gpu = await compose(doc, { gpuStorage: {} });

    expect([...quantized(exact)]).toEqual([0, 0, 0, 1]);
    expect([...quantized(gpu)]).toEqual([0, 0, 0, 0]);
    expect([...quantized(await compose(doc, { gpuStorage: { halfRounding: 'toward-zero' } }))]).toEqual([0, 0, 0, 0]);
  });

  it('keeps the exact 32-bit composite by default and rounds each level to 16-bit floats on request', async () => {
    const doc = createDocument();
    fill(doc, doc.activeId, [37, 91, 203, 255]);
    for (const alpha of [101, 57, 33, 19]) {
      const layer = addLayer(doc);
      fill(doc, layer, [Math.round(alpha * 0.7), Math.round(alpha * 0.2), alpha, alpha]);
      doc.changeLayer({ type: 'update', id: layer, patch: { opacity: 0.37 } });
    }

    const exact = await compose(doc);
    const gpu = await compose(doc, { gpuStorage: {} });

    expect([...exact]).not.toEqual([...gpu]);
    expect(Array.from(gpu, (value) => halfRound(value))).toEqual([...gpu]);
    for (let channel = 0; channel < 4; channel++) {
      expect(Math.abs(gpu[channel]! - exact[channel]!)).toBeLessThan(2 ** -10);
    }
  });

  it('rounds a masked folder\'s coverage to 16-bit floats and leaves an unmasked stack alone', async () => {
    const doc = createDocument();
    doc.changeLayer({ type: 'add-group' });
    const folder = doc.activeId;
    const inner = addLayer(doc, { type: 'add', place: { parentId: folder, side: 'above' } });
    fill(doc, inner, [200, 100, 50, 201]);
    mask(doc, folder, 77);
    const clipped = addLayer(doc, { type: 'add', place: { parentId: null, side: 'above' } });
    fill(doc, clipped, [10, 200, 30, 255]);
    doc.changeLayer({ type: 'update', id: clipped, patch: { clipping: true } });

    const gpu = await compose(doc, { gpuStorage: {} });

    expect(Array.from(gpu, (value) => halfRound(value))).toEqual([...gpu]);
    expect(gpu[3]).toBeGreaterThan(0);
  });

  it('copies a masked folder\'s coverage for clipping only when it stores levels as the screen does', async () => {
    const doc = createDocument();
    doc.changeLayer({ type: 'add-group' });
    const folder = doc.activeId;
    // An isolated folder, which does not copy its backdrop on entering as a fading one does.
    doc.changeLayer({ type: 'update', id: folder, patch: { blend: 'normal' } });
    const inner = addLayer(doc, { type: 'add', place: { parentId: folder, side: 'above' } });
    fill(doc, inner, [200, 100, 50, 201]);
    mask(doc, folder, 77);
    const clipped = addLayer(doc, { type: 'add', place: { parentId: null, side: 'above' } });
    fill(doc, clipped, [10, 200, 30, 255]);
    doc.changeLayer({ type: 'update', id: clipped, patch: { clipping: true } });
    const slice = vi.spyOn(Float32Array.prototype, 'slice');

    try {
      await compose(doc);
      expect(slice).not.toHaveBeenCalled();

      await compose(doc, { gpuStorage: {} });
      expect(slice).toHaveBeenCalled();
    } finally {
      slice.mockRestore();
    }
  });
});

describe('composeStack trace', () => {
  it('hands the callback copies, so changing an event changes neither the composite nor later events', async () => {
    const doc = createDocument();
    fill(doc, doc.activeId, [200, 100, 50, 255]);
    const top = addLayer(doc);
    fill(doc, top, [100, 0, 0, 128]);
    const plain = await compose(doc);
    const events: StackEvent[] = [];

    const traced = await compose(doc, undefined, (event) => {
      events.push(structuredClone(event));
      event.image.fill(0);
      if ('effective' in event) {
        event.effective.fill(0);
      }
    });

    expect([...traced]).toEqual([...plain]);
    expect(events.map((event) => event.type)).toEqual(['layer', 'layer']);
    // The second layer saw the first one's result, not the zeros the callback wrote into its copy.
    expect([...quantized(events[1]!.image)]).toEqual([...quantized(plain)]);
  });

  it('reports no contribution from a fading folder that drew nothing, with the backdrop unchanged', async () => {
    const doc = createDocument();
    fill(doc, doc.activeId, [255, 0, 0, 255]);
    doc.changeLayer({ type: 'add-group' });
    const folder = doc.activeId;
    doc.changeLayer({ type: 'update', id: folder, patch: { blend: 'pass-through', opacity: 0.5 } });
    const blank = addLayer(doc, { type: 'add', place: { parentId: folder, side: 'above' } });
    doc.changeLayer({ type: 'update', id: blank, patch: { name: 'Blank' } });
    const events: StackEvent[] = [];

    await compose(doc, undefined, (event) => events.push(event));

    const group = events.find((event) => event.type === 'group');
    expect(group).toMatchObject({ drew: false, mode: 'fade' });
    expect([...quantized((group as { effective: Float32Array }).effective)]).toEqual([0, 0, 0, 0]);
    expect([...quantized(group!.image)]).toEqual([255, 0, 0, 255]);
  });
});

/** Every 16-bit float value, ascending, from the bit patterns of the format. */
function halfFloats(): number[] {
  const values: number[] = [];
  for (let bits = 0; bits < 0x7c00; bits++) {
    const exponent = bits >> 10;
    const fraction = bits & 0x3ff;
    values.push(exponent === 0 ? fraction * 2 ** -24 : (1 + fraction / 1024) * 2 ** (exponent - 15));
  }

  return values;
}

/** The largest value of `table`, or 0, not above the magnitude of `sample`, capped at the largest 16-bit float. */
function floorHalf(table: number[], sample: number): number {
  const target = Math.abs(sample);
  let low = 0;
  let high = table.length;
  // The first index whose value is above the target.
  while (low < high) {
    const middle = (low + high) >> 1;
    if (table[middle]! <= target) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }

  return low === 0 ? 0 : table[low - 1]!;
}

/** The next float64 below positive `value`. */
function nextDown(value: number): number {
  return stepped(value, -1n);
}

/** The next float64 above positive `value`. */
function nextUp(value: number): number {
  return stepped(value, 1n);
}

function stepped(value: number, by: bigint): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  view.setBigUint64(0, view.getBigUint64(0) + by);
  return view.getFloat64(0);
}

/** The value of `table` nearest to the magnitude of `sample`, a tie going to the even bit pattern (the even index). */
function nearestHalf(table: number[], sample: number): number {
  const target = Math.abs(sample);
  if (target >= 65520) {
    return Infinity;
  }

  let low = 0;
  let high = table.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (table[middle]! <= target) {
      low = middle;
    } else {
      high = middle;
    }
  }

  const below = target - table[low]!;
  const above = table[high]! - target;
  return below < above || (below === above && low % 2 === 0) ? table[low]! : table[high]!;
}

/** Composites the first pixel of tile 0,0 of the document's shown layers, with each layer's own mask. */
function compose(doc: Doc, options?: ComposeOptions, trace?: (event: StackEvent) => void) {
  return composeStack(
    doc.layers,
    1,
    (layer) => (layer.tiles.get('0,0') as Uint8Array | undefined)?.slice(0, 4),
    doc.linearBlending(),
    undefined,
    (mask) => maskCoverage(mask.tiles.get('0,0'), mask.outside).slice(0, 1),
    trace,
    options
  );
}

function addLayer(doc: Doc, place?: Parameters<Doc['changeLayer']>[0] & { type: 'add' }) {
  doc.changeLayer(place ?? { type: 'add' });
  return doc.activeId;
}

/** Fills tile 0,0 of `layerId` with the premultiplied RGBA8 pixel `rgba`. */
function fill(doc: Doc, layerId: string, rgba: [number, number, number, number]) {
  const pixels = new Uint8Array(TILE_BYTES);
  for (let index = 0; index < TILE_BYTES; index += 4) {
    pixels.set(rgba, index);
  }

  doc.commit([{ layerId, key: '0,0', before: undefined, after: pixels }]);
}

/** Gives node `id` a mask whose stored coverage is `coverage` everywhere in tile 0,0. */
function mask(doc: Doc, id: string, coverage: number) {
  doc.changeLayer({ type: 'add-mask', id });
  doc.commit([{
    layerId: doc.node(id)!.mask!.id, key: '0,0', before: undefined,
    after: packMaskTile(new Uint8Array(MASK_TILE_PIXELS).fill(coverage))
  }]);
}

import { createDocument } from '@app-game/paint-core/document';
import { createPaintRenderer } from '@app-game/paint-core/gpu/renderer';
import { composeStack, quantized, tileSources } from '@app-game/paint-core/layerStack';
import { inspectPixel } from '@app-game/paint-core/testing/pixelProvenance';
import { addLayer, addMask, scenarios, type Doc } from './layerMaskVerification';

/**
 * Checks that the pixel provenance probe (`inspectPixel`) reports the byte the renderer composes. Draws stacks through
 * the real renderer, reads its 8-bit composed image before paper (`readDebugComposed`) and compares it with the CPU
 * composite that stores intermediates as the screen does (`composeStack` with `gpuStorage`, rounding 16-bit floats as
 * the device measures, which the probe uses), and `inspectPixel` itself at a grid of pixels plus the corners.
 *
 * The `exact` stacks, a masked clipping base whose scaled alpha sits on every 8-bit rounding boundary, must match byte
 * for byte. The translucent stacks and the layer mask scenarios may differ where the GPU's own float arithmetic
 * (division, fused multiply-add) rounds a value across a level differently from the CPU's: at most {@link NOISE} of the
 * bytes, each one level off. Every stack runs in both blending settings. The composite
 * that keeps everything in 32-bit floats and the other rounding mode are measured on the same pixels and reported,
 * for what the storage changes.
 */
export async function verifyPixelProvenance(report: (message: string) => void) {
  const rounding = await measureRounding();
  const other = rounding === 'nearest-even' ? 'toward-zero' : 'nearest-even';
  report(`This GPU rounds 16-bit float writes ${rounding === 'toward-zero' ? 'towards zero' : 'to nearest even'}`);
  for (const linear of [false, true]) {
    await verifyTransparentOverlay(linear);
    for (const [name, { exact, build }] of Object.entries(stacks)) {
      const label = `${name}${linear ? ', smooth color' : ''}`;
      const doc = createDocument();
      build(doc);
      doc.setLinearBlending(linear);
      const composed = await readComposed(doc, linear);
      const probe = quantized(await composite(doc, linear, { gpuStorage: { halfRounding: rounding } }));
      const wrong = differences(composed, probe);
      const largest = largestDifference(composed, probe);
      const otherWrong = differences(
        composed,
        quantized(await composite(doc, linear, { gpuStorage: { halfRounding: other } }))
      );
      const exactWrong = differences(composed, quantized(await composite(doc, linear, {})));
      report(
        `${label}: ${wrong} of ${composed.length} bytes differ from the probe's compositor (largest ${largest}); ${otherWrong} with ${other} rounding, ${exactWrong} with 32-bit floats`
      );
      if (exact ? wrong : wrong > composed.length * NOISE || largest > 1) {
        throw new Error(
          `${label}: the probe's compositor differs from the renderer in ${wrong} bytes (largest ${largest}), for example ${firstDifferences(composed, probe)}.`
        );
      }

      // The probe itself, on the same pixels, from the document alone.
      let probed = 0;
      for (const [x, y] of [...grid(), [0, 0], [255, 0], [0, 255], [255, 255]] as const) {
        const { finalRgba } = await inspectPixel(
          {
            nodes: doc.nodes,
            linearBlending: linear,
            halfRounding: rounding,
            revision: doc.revision,
            documentHash: '',
            transient: null
          },
          { x, y },
          async (tile) => tile as Uint8Array
        );
        const at = (y * 256 + x) * 4;
        const tile = [...probe.subarray(at, at + 4)];
        const gpu = [...composed.subarray(at, at + 4)];
        if (finalRgba.some((value, channel) => value !== tile[channel])) {
          throw new Error(`${label}: inspectPixel(${x}, ${y}) gave ${finalRgba}, the tile composite ${tile}.`);
        }

        if (exact && finalRgba.some((value, channel) => value !== gpu[channel])) {
          throw new Error(`${label}: inspectPixel(${x}, ${y}) gave ${finalRgba}, the renderer composed ${gpu}.`);
        }

        probed++;
      }

      report(
        `  inspectPixel equals the tile composite at ${probed} pixels${exact ? " and the renderer's composed byte at all of them" : ''}`
      );
    }
  }
}

/** Even where the pass draws a tile, fully transparent texels must preserve the underlying half-float colors. */
async function verifyTransparentOverlay(linear: boolean) {
  const doc = createDocument();
  doc.setLinearBlending(linear);
  addLayer(doc, null, 'Backdrop', [235, 220, 190], (x, y) => 160 + ((x ^ y) & 95), {});
  addLayer(doc, null, 'Tint', [240, 120, 40], (x) => x, { opacity: 0.83 });
  const before = await readComposed(doc, linear);

  addLayer(doc, null, 'Overlay', [120, 160, 220], (x) => x % 2 * 255, { blend: 'overlay' });
  const after = await readComposed(doc, linear);
  for (let offset = 0; offset < before.length; offset += 8) {
    for (let channel = 0; channel < 4; channel++) {
      if (before[offset + channel] !== after[offset + channel]) {
        throw new Error(`Transparent overlay changed byte ${offset + channel} (linear blending ${linear}).`);
      }
    }
  }
}

/** The share of bytes the GPU's float arithmetic may round to a neighbouring level in a stack that is not `exact`. */
const NOISE = 0.001;

/** Pixels spread over the tile, an uneven stride so they sample all alpha and coverage combinations. */
function grid() {
  const points: [number, number][] = [];
  for (let y = 3; y < 256; y += 29) {
    for (let x = 5; x < 256; x += 31) {
      points.push([x, y]);
    }
  }

  return points;
}

/** The compared stacks. */
const stacks: Record<string, { exact: boolean; build: (doc: Doc) => void }> = {
  'one normal layer at every alpha and premultiplied red value': {
    exact: true,
    build(doc) {
      const pixels = new Uint8Array(256 * 256 * 4);
      for (let alpha = 0; alpha < 256; alpha++) {
        for (let x = 0; x < 256; x++) {
          const red = Math.min(x, alpha);
          pixels.set([red, alpha - red, alpha, alpha], (alpha * 256 + x) * 4);
        }
      }

      doc.commit([{ layerId: doc.activeId, key: '0,0', before: undefined, after: pixels }]);
    }
  },
  // The alpha of the base times the coverage of its mask crosses every rounding boundary of an 8-bit texture.
  'a masked clipping base with every alpha and coverage': {
    exact: true,
    build(doc) {
      const base = addLayer(doc, null, 'Base', [0, 0, 0], (x) => x, {});
      addMask(doc, base, (_x, y) => y);
      addLayer(doc, null, 'Clipped', [0, 0, 0], () => 255, { clipping: true });
      addLayer(doc, null, 'Tinted', [250, 120, 40], (x) => 255 - x, { clipping: true, blend: 'multiply', opacity: 0.6 });
    }
  },
  'a black base at alpha 100 with mask coverage 1': {
    exact: true,
    build(doc) {
      const base = addLayer(doc, null, 'Base', [0, 0, 0], () => 100, {});
      addMask(doc, base, () => 1);
      addLayer(doc, null, 'Clipped', [0, 0, 0], () => 255, { clipping: true });
    }
  },
  'four translucent layers, Normal and Multiply': {
    exact: false,
    build(doc) {
      addLayer(doc, null, 'Paper', [235, 220, 190], (x, y) => 160 + ((x ^ y) & 95), {});
      addLayer(doc, null, 'Warm', [240, 120, 40], (x) => x, { opacity: 0.83 });
      addLayer(doc, null, 'Shade', [60, 50, 140], (_x, y) => y, { blend: 'multiply', opacity: 0.71 });
      addLayer(doc, null, 'Mist', [255, 255, 255], (_x, y) => 255 - y, { opacity: 0.17 });
    }
  },
  'six translucent layers in every blend mode': {
    exact: false,
    build(doc) {
      addLayer(doc, null, 'Paper', [235, 220, 190], (x, y) => 160 + ((x ^ y) & 95), {});
      addLayer(doc, null, 'Warm', [240, 120, 40], (x) => x, { opacity: 0.83 });
      addLayer(doc, null, 'Shade', [60, 50, 140], (_x, y) => y, { blend: 'multiply', opacity: 0.71 });
      addLayer(doc, null, 'Light', [250, 240, 180], (x, y) => (x + y) >> 1, { blend: 'screen', opacity: 0.37 });
      addLayer(doc, null, 'Contrast', [120, 160, 220], (x, y) => (x * y) & 255, { blend: 'overlay', opacity: 0.93 });
      addLayer(doc, null, 'Glaze', [200, 30, 90], (x) => 255 - x, { opacity: 0.29 });
      addLayer(doc, null, 'Mist', [255, 255, 255], (_x, y) => 255 - y, { opacity: 0.17 });
    }
  },
  ...Object.fromEntries(Object.entries(scenarios).map(([name, build]) => [name, { exact: false, build }]))
};

/** Whether each byte of `a` differs from `b`, counted. */
function differences(a: ArrayLike<number>, b: ArrayLike<number>) {
  let count = 0;
  for (let index = 0; index < a.length; index++) {
    count += Number(a[index] !== b[index]);
  }

  return count;
}

/** The largest distance between corresponding bytes of `a` and `b`. */
function largestDifference(a: ArrayLike<number>, b: ArrayLike<number>) {
  let largest = 0;
  for (let index = 0; index < a.length; index++) {
    largest = Math.max(largest, Math.abs(a[index]! - b[index]!));
  }

  return largest;
}

/** The first few pixels where `a` and `b` differ, as `x,y: a → b`. */
function firstDifferences(a: ArrayLike<number>, b: ArrayLike<number>) {
  const found: string[] = [];
  for (let index = 0; index < a.length && found.length < 6; index += 4) {
    if ([0, 1, 2, 3].some((channel) => a[index + channel] !== b[index + channel])) {
      const pixel = index / 4;
      found.push(
        `${pixel % 256},${Math.floor(pixel / 256)}: [${[0, 1, 2, 3].map((channel) => a[index + channel])}] → [${[0, 1, 2, 3].map((channel) => b[index + channel])}]`
      );
    }
  }

  return found.join('; ');
}

/** The CPU composite of tile 0,0, premultiplied 0–1 floats. */
function composite(doc: Doc, linear: boolean, options: Parameters<typeof composeStack>[7]) {
  const sources = tileSources('0,0', (data) => data as Uint8Array);
  return composeStack(doc.layers, 256 * 256, sources.read, linear, undefined, sources.readMask, undefined, options);
}

/** How the GPU rounds its 16-bit float composition levels, from the renderer that composes them. */
async function measureRounding() {
  const renderer = await createPaintRenderer(new OffscreenCanvas(1, 1), () => {}, { debugBridge: true });
  try {
    if (!renderer.debugHalfRounding) {
      throw new Error('The renderer has no debug capture; run the verification from the dev server.');
    }

    return await renderer.debugHalfRounding();
  } finally {
    renderer.destroy();
  }
}

/** The renderer's 8-bit composed image of tile 0,0 at 100%, premultiplied, before paper. */
async function readComposed(doc: Doc, linear: boolean) {
  const errors: string[] = [];
  const renderer = await createPaintRenderer(new OffscreenCanvas(256, 256), (message) => errors.push(message), {
    debugBridge: true
  });
  try {
    renderer.setLinearBlending(linear);
    const read = renderer.readDebugComposed;
    if (!read) {
      throw new Error('The renderer has no debug capture; run the verification from the dev server.');
    }

    const { data, frame } = await read(
      doc.layers,
      { x: 128, y: 128, zoom: 1, angle: 0, mirrored: false },
      { width: 256, height: 256 },
      1
    );
    await renderer.submitted();
    if (errors.length) {
      throw new Error(errors.join('\n'));
    }

    if (frame.width !== 256 || frame.height !== 256) {
      throw new Error(`The composed image is ${frame.width}×${frame.height}, not 256×256.`);
    }

    return Uint8Array.from(data);
  } finally {
    renderer.destroy();
  }
}

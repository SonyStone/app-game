import { blendModes, fillShapesBlend } from '@app-game/paint-gpu/blendModes';
import { writePsd, type PsdLayer } from '@app-game/psd';
import { openPsd } from '@app-game/psd/viewer';
import { describe, expect, it } from 'vitest';
import type { BlendMode, DocumentNode } from './document';
import { composeStack, quantized } from './layerStack';
import { shownLayers } from './layerTree';

/** Pixels on a side of the compared drawings: small, but enough pairs of colors and alphas for every branch. */
const side = 64;

/**
 * Paint's compositor against the codec's Photoshop renderer, which was fitted to Photoshop's own output byte for byte.
 * It works in floats where Photoshop rounds each step to 8 bits, so a step may land a few levels apart where a mode
 * amplifies rounding (a division by a dark source); the bulk of the pixels must agree within `usual`.
 */
describe('blend modes as Photoshop composites them', () => {
  for (const mode of blendModes) {
    it(`${mode} over an opaque and a translucent backdrop`, async () => {
      for (const opaque of [true, false]) {
        await compare(
          [
            noise('Back', 1, opaque ? () => 255 : (value) => value),
            { ...noise('Front', 2, (value) => value), blend: mode }
          ],
          opaque ? 2 : 4
        );
      }
    });
  }

  it('applies Fill inside the modes that take it there, and as opacity in the others', async () => {
    for (const mode of blendModes.filter(
      (mode) => fillShapesBlend(mode) || mode === 'multiply' || mode === 'dissolve'
    )) {
      await compare(
        [noise('Back', 3, () => 255), { ...noise('Front', 4, () => 255), blend: mode, fill: 0.6, opacity: 0.8 }],
        3
      );
    }
  });

  it.each(['normal', 'multiply', 'linear-dodge'] as const)(
    'keeps layers clipped to a soft-edged %s base within its shape',
    async (blend) => {
      for (const opaque of [true, false]) {
        for (const clipped of [{}, { blend: 'screen', opacity: 0.7 }] as const) {
          const base = { ...noise('Base', 6, (value) => value), blend, opacity: blend === 'normal' ? 1 : 0.6 };
          await compare(
            [
              noise('Back', 5, opaque ? () => 255 : (value) => value),
              base,
              { ...noise('Clipped', 7, (value) => value), clipping: true, ...clipped }
            ],
            4
          );
        }
      }
    }
  );
});

type TestLayer = Omit<PsdLayer, 'blend'> & { blend: BlendMode };

/** A canvas-sized layer of seeded random colors whose alpha is `alpha` of another random byte. */
function noise(name: string, seed: number, alpha: (value: number) => number): TestLayer {
  let state = seed * 7919;
  const next = () => (state = (state * 48271) % 2147483647) & 255;
  const pixels = new Uint8Array(side * side * 4);
  for (let index = 0; index < pixels.length; index += 4) {
    pixels.set([next(), next(), next(), alpha(next())], index);
  }

  return {
    name,
    left: 0,
    top: 0,
    width: side,
    height: side,
    pixels,
    opacity: 1,
    visible: true,
    blend: 'normal',
    clipping: false,
    transparencyLocked: false
  };
}

/** Composites `layers` with both and checks the colors, weighted by alpha, and the alphas: 98% within `usual` levels. */
async function compare(layers: TestLayer[], usual: number) {
  const camel = (mode: string) =>
    mode.replace(/-(.)/g, (_, letter: string) => letter.toUpperCase()) as PsdLayer['blend'];
  const file = await writePsd(
    { width: side, height: side, layers: layers.map((layer) => ({ ...layer, blend: camel(layer.blend) })) },
    new Uint8Array(side * side * 4)
  );
  const opened = await openPsd(file);
  if (!opened.ok) {
    throw opened.error;
  }

  const rendered = opened.value.renderRegion(
    { left: 0, top: 0, width: side, height: side },
    {
      linearBlending: false,
      approximate: false,
      textGamma: null,
      vectorPaths: false,
      typeLayers: false,
      smartObjects: null
    }
  );
  opened.value.close();
  if (!rendered.ok) {
    throw rendered.error;
  }

  const nodes = layers.map((layer, index): DocumentNode => ({ ...layer, id: `${index}`, tiles: new Map() }));
  const ours = quantized(
    await composeStack(
      shownLayers(nodes),
      side * side,
      ({ id }) => premultiplied(layers[Number(id)]!.pixels),
      false,
      undefined,
      undefined,
      undefined,
      { width: side }
    )
  );
  const theirs = premultiplied(rendered.value.pixels);
  let beyond = 0;
  for (let index = 0; index < ours.length; index++) {
    beyond += Number(Math.abs(ours[index]! - theirs[index]!) > usual);
  }

  expect(
    beyond / ours.length,
    `${layers.at(-1)!.blend}: ${beyond} of ${ours.length} values beyond ${usual}`
  ).toBeLessThan(0.02);
}

function premultiplied(straight: Uint8Array): Uint8Array {
  return straight.map((value, index) =>
    index % 4 === 3 ? value : Math.round((value * straight[index + 3 - (index % 4)]!) / 255)
  );
}

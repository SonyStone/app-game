import { blendModes } from '@app-game/paint-core/blendModes';
import { TILE_BYTES, type Layer, type LayerGroup } from '@app-game/paint-core/document';
import { createPaintRenderer } from '@app-game/paint-core/gpu/renderer';
import { packMaskTile } from '@app-game/paint-core/layerMask';
import { composeStack, quantized, tileSources } from '@app-game/paint-core/layerStack';
import { shownLayers } from '@app-game/paint-core/layerTree';
import type { ColorTable } from '@app-game/paint-core/testing/colorTable';

/**
 * Renders every blend mode, Fill, adjustments and clipping bases that blend with their clipped layers through the real
 * renderer and compares the composed pixels with the CPU compositor (`composeStack`), whose blend math paint-core's
 * `blendModes.photoshop` test checks against Photoshop's. Layers hold many colors at many alphas, over an opaque and a
 * translucent backdrop, in both blending settings.
 *
 * Modes that divide by a dark color magnify the GPU's float rounding, so a few pixels may lie further off: 99.5% must
 * be within 2 levels. Dissolve must put its grain on the same pixels.
 */
export async function verifyBlendModes(report: (message: string) => void) {
  const canvas = new OffscreenCanvas(256, 256);
  const errors: string[] = [];
  const renderer = await createPaintRenderer(canvas, (message) => errors.push(message));
  const failures: string[] = [];
  try {
    for (const [name, front] of scenarios()) {
      for (const opaque of [true, false]) {
        for (const linear of [false, true]) {
          const nodes = [noise('back', 1, (value) => (opaque ? 255 : value)), ...front];
          const layers = [...shownLayers(nodes)];
          const sources = tileSources('0,0', (data) => data as Uint8Array);
          const expected = quantized(
            await composeStack(layers, TILE_BYTES / 4, sources.read, linear, undefined, sources.readMask)
          );
          renderer.reset();
          renderer.setLinearBlending(linear);
          await renderer.render(
            layers,
            { x: 128, y: 128, zoom: 1, angle: 0, mirrored: false },
            { width: 256, height: 256 },
            1,
            true
          );
          const { data } = await renderer.readComposed();
          let beyond = 0;
          let most = 0;
          for (let index = 0; index < data.length; index++) {
            const difference = Math.abs(data[index]! - expected[index]!);
            most = Math.max(most, difference);
            beyond += Number(difference > 2);
          }

          const share = beyond / data.length;
          const label = `${name}, ${opaque ? 'opaque' : 'translucent'} backdrop${linear ? ', smooth color' : ''}`;
          report(`${label}: ${(share * 100).toFixed(3)}% beyond 2 levels, at most ${most}`);
          if (share > 0.005) {
            failures.push(label);
          }
        }
      }
    }
  } finally {
    renderer.destroy();
  }

  if (errors.length || failures.length) {
    throw new Error([...errors, ...failures].join('\n'));
  }
}

/** Nodes above the backdrop, by what they check. */
function* scenarios(): Generator<[string, (Layer | LayerGroup)[]]> {
  for (const blend of blendModes) {
    yield [blend, [{ ...noise('front', 2), blend, opacity: 0.8 }]];
  }

  for (const blend of ['color-dodge', 'linear-light', 'hard-mix', 'difference', 'multiply', 'dissolve'] as const) {
    yield [`${blend} at Fill 60%`, [{ ...noise('front', 3), blend, fill: 0.6 }]];
  }

  yield ['color-dodge with alpha as Fill', [{ ...noise('front', 4), blend: 'color-dodge', alphaFills: true }]];
  yield [
    'masked and inverted hue',
    [{ ...noise('front', 5), blend: 'hue', mask: { ...gradientMask, inverted: true } }]
  ];
  yield [
    'a Color Burn base with clipped layers',
    [
      { ...noise('base', 6), blend: 'color-burn', opacity: 0.7 },
      { ...noise('clipped', 7), clipping: true, blend: 'soft-light' },
      { ...noise('top', 8), clipping: true, opacity: 0.5 }
    ]
  ];
  yield [
    'a soft Normal base with clipped layers',
    [
      noise('base', 11),
      { ...noise('clipped', 12), clipping: true },
      { ...noise('top', 13), clipping: true, blend: 'screen', opacity: 0.7, mask: gradientMask }
    ]
  ];
  yield [
    'a clipped layer at Fill 50% on a soft Multiply base',
    [
      { ...noise('base', 14), blend: 'multiply', opacity: 0.6 },
      { ...noise('clipped', 15), clipping: true, blend: 'linear-light', fill: 0.5 }
    ]
  ];
  yield [
    'a clipping base that blends apart',
    [
      { ...noise('base', 16), clipsApart: true },
      { ...noise('clipped', 17), clipping: true, blend: 'multiply' }
    ]
  ];
  yield [
    'a Luminosity folder',
    [
      { ...noise('inside', 9), parentId: 'folder' },
      { kind: 'group', id: 'folder', name: '', visible: true, opacity: 0.6, blend: 'luminosity' }
    ]
  ];
  yield [
    'a channelwise adjustment',
    [adjustment({ ramp: ramp(([r, g, b]) => [255 - r, g / 2, Math.min(255, b * 2)]) })]
  ];
  const swap: ColorTable = {
    ramp: ramp((color) => color),
    cube: { side: 9, colors: cube(9, ([r, g, b]) => [g, b, (r + g) / 2]) }
  };
  yield ['an adjustment that mixes channels', [adjustment(swap)]];
  yield ['a masked Screen adjustment', [{ ...adjustment(swap), blend: 'screen', opacity: 0.7, mask: gradientMask }]];
  yield ['an adjustment clipped to a layer', [noise('base', 10), { ...adjustment(swap), clipping: true }]];
}

function adjustment(table: ColorTable): Layer {
  return {
    id: 'adjustment',
    name: '',
    visible: true,
    opacity: 1,
    blend: 'normal',
    adjustment: table,
    tiles: new Map()
  };
}

const gradientMask = {
  id: 'mask',
  outside: 255,
  enabled: true,
  linked: true,
  inverted: false,
  tiles: new Map([['0,0', packMaskTile(Uint8Array.from({ length: 65536 }, (_, index) => index & 255))]])
};

type Rgb = [number, number, number];

function ramp(change: (color: Rgb) => Rgb): Uint8Array {
  return Uint8Array.from({ length: 256 }, (_, level) => level).reduce((out, level) => {
    out.set([...change([level, level, level]), 255], level * 4);
    return out;
  }, new Uint8Array(1024));
}

function cube(side: number, change: (color: Rgb) => Rgb): Uint8Array {
  const colors = new Uint8Array(side ** 3 * 4);
  const level = (index: number) => (index * 255) / (side - 1);
  for (let index = 0; index < side ** 3; index++) {
    const color: Rgb = [
      level(index % side),
      level(Math.floor(index / side) % side),
      level(Math.floor(index / side ** 2))
    ];
    colors.set([...change(color), 255], index * 4);
  }

  return colors;
}

/** A layer whose tile 0,0 holds seeded random premultiplied colors with the alpha `alpha` makes of a random byte. */
function noise(id: string, seed: number, alpha: (value: number) => number = (value) => value): Layer {
  let state = seed * 7919;
  const next = () => (state = (state * 48271) % 2147483647) & 255;
  const pixels = new Uint8Array(TILE_BYTES);
  for (let index = 0; index < TILE_BYTES; index += 4) {
    const a = alpha(next());
    pixels.set(
      [Math.round((next() * a) / 255), Math.round((next() * a) / 255), Math.round((next() * a) / 255), a],
      index
    );
  }

  return { id, name: id, visible: true, opacity: 1, blend: 'normal', tiles: new Map([['0,0', pixels]]) };
}

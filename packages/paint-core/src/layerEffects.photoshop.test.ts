import { openPsd } from '@app-game/psd/viewer';
import { describe, expect, it } from 'vitest';
import type { DocumentNode, Layer, LayerGroup } from './document';
import { createEffectCoverage } from './effectCoverage';
import type { LayerEffect } from './layerEffects';
import { packMaskTile } from './layerMask';
import { composeStack, quantized, tileSources } from './layerStack';
import { shownLayers } from './layerTree';
import { writePsdFile } from './psdFile';
import { packTile, TILE_BYTES, type TileData } from './tilePixels';

/** The compared drawings cover the corners of four tiles, so that effects cross tile borders. */
const side = 384;
const read = async (data: TileData) => data as Uint8Array;

/**
 * Layer effects as Paint composites them against the codec's Photoshop renderer. Coverage comes from the same kernels,
 * so this checks its tiles, the order of the coats, and how they blend.
 */
describe('layer effects as Photoshop composites them', { timeout: 30_000 }, () => {
  const color: [number, number, number] = [200, 40, 90];
  const shadow: Extract<LayerEffect, { kind: 'dropShadow' | 'innerShadow' }> = {
    kind: 'dropShadow',
    blend: 'multiply',
    opacity: 0.6,
    color,
    angle: 120,
    globalLight: false,
    distance: 14,
    spread: 20,
    size: 18,
    noise: 0,
    smoothContour: false,
    knockedOut: true
  };
  const glow: Extract<LayerEffect, { kind: 'outerGlow' | 'innerGlow' }> = {
    kind: 'outerGlow',
    blend: 'screen',
    opacity: 0.8,
    color,
    precise: false,
    spread: 10,
    size: 24,
    range: 50,
    noise: 0,
    fromCenter: false,
    smoothContour: false
  };
  const stroke: Extract<LayerEffect, { kind: 'stroke' }> = {
    kind: 'stroke',
    blend: 'normal',
    opacity: 1,
    color,
    position: 'outside',
    size: 5,
    replaces: true
  };
  const overlay: LayerEffect = { kind: 'colorOverlay', blend: 'normal', opacity: 0.5, color };
  const satin: LayerEffect = {
    kind: 'satin',
    blend: 'multiply',
    opacity: 0.5,
    color,
    angle: 19,
    distance: 11,
    size: 14,
    invert: true,
    smoothContour: false
  };

  it.each<[string, LayerEffect[]]>([
    ['a Drop Shadow', [shadow]],
    ['a Drop Shadow that shows through', [{ ...shadow, knockedOut: false }]],
    [
      'two Drop Shadows, one with a contour',
      [
        {
          ...shadow,
          blend: 'normal',
          contour: [
            [0, 0, true],
            [120, 255, false],
            [255, 40, true]
          ]
        },
        { ...shadow, distance: 30, angle: -60, size: 0, spread: 0 }
      ]
    ],
    ['an Outer Glow', [glow]],
    ['a Color Dodge Outer Glow', [{ ...glow, blend: 'color-dodge', precise: true }]],
    ['an outside stroke', [stroke]],
    ['a translucent outside stroke', [{ ...stroke, opacity: 0.4 }]],
    ['an inside stroke', [{ ...stroke, position: 'inside' }]],
    ['a translucent inside stroke', [{ ...stroke, position: 'inside', opacity: 0.4 }]],
    ['a centered stroke', [{ ...stroke, position: 'center', size: 8 }]],
    ['a Color Overlay', [overlay]],
    ['a Linear Burn Color Overlay', [{ ...overlay, blend: 'linear-burn' }]],
    ['Satin', [satin]],
    ['an Inner Glow', [{ ...glow, kind: 'innerGlow' }]],
    ['an Inner Glow from the center', [{ ...glow, kind: 'innerGlow', fromCenter: true }]],
    ['an Inner Shadow', [{ ...shadow, kind: 'innerShadow' }]],
    [
      'all of them',
      [shadow, glow, stroke, overlay, satin, { ...glow, kind: 'innerGlow' }, { ...shadow, kind: 'innerShadow' }]
    ]
  ])('%s', async (_name, effects) => {
    for (const opaque of [true, false]) {
      await compare([backdrop(opaque), { ...blob('Styled', 1), effects }]);
    }
  });

  it.each<[string, Partial<Layer>]>([
    ['Multiply at 70%', { blend: 'multiply', opacity: 0.7 }],
    ['Fill 0', { fill: 0 }],
    ['Linear Dodge at Fill 40%', { blend: 'linear-dodge', fill: 0.4 }],
    ['a mask', { mask: halfMask }]
  ])('on a layer with %s', async (_name, patch) => {
    await compare([backdrop(true), { ...blob('Styled', 1), ...patch, effects: [shadow, stroke, overlay] }]);
  });

  it('over and around the layers clipped to it', async () => {
    const effects = [shadow, { ...overlay, opacity: 0.3 }, { ...glow, kind: 'innerGlow' as const }];
    await compare([
      backdrop(true),
      { ...blob('Base', 1), effects },
      { ...blob('Clipped', 2), clipping: true, blend: 'screen', opacity: 0.8 }
    ]);
  });

  it('within the clipping base of a clipped layer', async () => {
    await compare([
      backdrop(true),
      blob('Base', 1),
      { ...blob('Clipped', 2), clipping: true, effects: [shadow, stroke] }
    ]);
  });

  it.each(['normal', 'multiply', 'pass-through'] as const)('on a %s folder', async (blend) => {
    const folder: LayerGroup = {
      kind: 'group',
      id: 'folder',
      name: 'Folder',
      visible: true,
      opacity: 0.9,
      blend,
      effects: [shadow, stroke]
    };
    await compare([
      backdrop(true),
      { ...blob('One', 1), parentId: 'folder', effects: [overlay] },
      { ...blob('Two', 2), parentId: 'folder', opacity: 0.6 },
      folder
    ]);
  });
});

/** A soft-edged shape across the tile corner at 256, 256, of slowly changing colors. */
function blob(id: string, seed: number): Layer {
  const center = 150 + seed * 50;
  return painted(id, (x, y) => {
    const distance = Math.hypot(x - center, (y - 220) * (1 + seed / 4));
    const alpha = Math.max(0, Math.min(1, (90 - distance) / (seed * 6)));
    return [(x * seed) & 255, (y * 2) & 255, (x + y + seed * 90) & 255, Math.round(alpha * 255)];
  });
}

function backdrop(opaque: boolean): Layer {
  return painted('Back', (x, y) => [120 + ((x >> 3) & 63), 90 + ((y >> 2) & 63), 180, opaque ? 255 : (x + y) & 255]);
}

/** A layer whose straight color at each document pixel is `color`. */
function painted(id: string, color: (x: number, y: number) => [number, number, number, number]): Layer {
  const tiles = new Map<string, TileData>();
  for (const [tx, ty] of tilePlaces()) {
    const tile = new Uint8Array(TILE_BYTES);
    for (let index = 0; index < TILE_BYTES; index += 4) {
      const x = tx * 256 + ((index / 4) % 256);
      const y = ty * 256 + Math.floor(index / 1024);
      if (x < side && y < side) {
        const [r, g, b, a] = color(x, y);
        tile.set([r, g, b].map((value) => Math.round((value * a) / 255)).concat(a), index);
      }
    }

    tiles.set(`${tx},${ty}`, packTile(tile));
  }

  return { id, name: id, visible: true, opacity: 1, blend: 'normal', tiles };
}

const halfMask = {
  id: 'mask',
  outside: 255,
  enabled: true,
  linked: true,
  inverted: false,
  tiles: new Map([['0,0', packMaskTile(Uint8Array.from({ length: 65536 }, (_, index) => (index >> 8) & 255))]])
};

function* tilePlaces(): Generator<[number, number]> {
  for (let ty = 0; ty * 256 < side; ty++) {
    for (let tx = 0; tx * 256 < side; tx++) {
      yield [tx, ty];
    }
  }
}

/** Composites `nodes` with both; 99% of the premultiplied values must be within 3 levels, and all within 24. */
async function compare(nodes: DocumentNode[]) {
  const canvas = { left: 0, top: 0, width: side, height: side };
  const file = await writePsdFile(nodes, read, canvas, false);
  const opened = await openPsd(new Uint8Array(await file.arrayBuffer()));
  if (!opened.ok) {
    throw opened.error;
  }

  const rendered = opened.value.renderRegion(canvas, {
    linearBlending: false,
    approximate: true,
    textGamma: null,
    vectorPaths: false,
    typeLayers: false,
    smartObjects: null
  });
  opened.value.close();
  if (!rendered.ok) {
    throw rendered.error;
  }

  const theirs = rendered.value.pixels;
  const { coverage } = await createEffectCoverage(read).update(nodes, false);
  const layers = shownLayers(nodes, coverage);
  let beyond = 0;
  let most = 0;
  for (const [tx, ty] of tilePlaces()) {
    const { read: pixels, readMask } = tileSources(`${tx},${ty}`, read);
    const ours = quantized(await composeStack(layers, TILE_BYTES / 4, pixels, false, undefined, readMask));
    for (let index = 0; index < ours.length; index++) {
      const x = tx * 256 + ((index >> 2) % 256);
      const y = ty * 256 + (index >> 10);
      if (x >= side || y >= side) {
        continue;
      }

      const at = (y * side + x) * 4;
      const alpha = theirs[at + 3]!;
      const expected = index % 4 === 3 ? alpha : (theirs[at + (index % 4)]! * alpha) / 255;
      const difference = Math.abs(ours[index]! - expected);
      most = Math.max(most, difference);
      beyond += Number(difference > 3);
    }
  }

  const share = beyond / (side * side * 4);
  expect(share, `${(share * 100).toFixed(2)}% beyond 3 levels, at most ${most}`).toBeLessThan(0.01);
  expect(most).toBeLessThanOrEqual(24);
}

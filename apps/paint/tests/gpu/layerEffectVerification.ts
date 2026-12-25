import { TILE_BYTES, type DocumentNode, type Layer } from '@app-game/paint-core/document';
import { createPaintRenderer } from '@app-game/paint-core/gpu/renderer';
import type { LayerEffect } from '@app-game/paint-core/layerEffects';
import { packMaskTile } from '@app-game/paint-core/layerMask';
import { composeStack, quantized, tileSources } from '@app-game/paint-core/layerStack';
import { shownLayers } from '@app-game/paint-core/layerTree';
import { createEffectCoverage } from '@app-game/paint-core/testing/effectCoverage';
import { packTile, type TileData } from '@app-game/paint-core/tilePixels';

/**
 * Renders layers and folders with effects through the real renderer and compares the composed pixels with the CPU
 * compositor (`composeStack`), whose effects paint-core's `layerEffects.photoshop` test checks against Photoshop's, in
 * both blending settings: 99.5% must be within 2 levels. Then moves a layer's pixels and checks that the changed
 * coverage reaches the screen, and reports what a frame costs with effects and without.
 */
export async function verifyLayerEffects(report: (message: string) => void) {
  const errors: string[] = [];
  const failures: string[] = [];
  const renderer = await createPaintRenderer(new OffscreenCanvas(SIDE, SIDE), (message) => errors.push(message));
  const composed = async (nodes: readonly DocumentNode[], coverage: Coverage) => {
    await renderer.render([...shownLayers(nodes, coverage)], camera, { width: SIDE, height: SIDE }, 1, true);
    return (await renderer.readComposed()).data;
  };
  try {
    for (const [name, front] of Object.entries(scenarios)) {
      for (const linear of [false, true]) {
        const nodes = [backdrop, ...front()];
        const effects = createEffectCoverage(read);
        const { coverage } = await effects.update(nodes, linear);
        renderer.reset();
        renderer.setLinearBlending(linear);
        const label = `${name}${linear ? ', smooth color' : ''}`;
        await check(label, await composed(nodes, coverage), nodes, coverage, linear);

        const styled = nodes[1] as Layer;
        const moved = styled.tiles.get('0,0')!;
        styled.tiles.delete('0,0');
        styled.tiles.set('1,0', moved);
        const { changes } = await effects.update(nodes, linear);
        const pixels = ['0,0', '1,0'].map((key) => ({ layerId: styled.id, key, before: undefined, after: undefined }));
        renderer.restore(pixels, [...shownLayers(nodes, coverage)]);
        renderer.refreshTiles(changes);
        await check(`${label}, moved`, await composed(nodes, coverage), nodes, coverage, linear);
      }
    }

    const nodes = [backdrop, ...scenarios['every effect over one another']!()];
    const { coverage } = await createEffectCoverage(read).update(nodes, true);
    for (const [name, shown] of [
      ['every effect', coverage],
      ['the same layers without effects', new Map()]
    ] as const) {
      const start = performance.now();
      for (let frame = 0; frame < 20; frame++) {
        renderer.invalidateView();
        await renderer.render([...shownLayers(nodes, shown)], camera, { width: 1920, height: 1080 }, 1, true);
        await renderer.submitted();
      }

      report(`1920×1080, ${name}: ${((performance.now() - start) / 20).toFixed(2)} ms per frame`);
    }
  } finally {
    renderer.destroy();
  }

  if (errors.length || failures.length) {
    throw new Error([...errors, ...failures].join('\n'));
  }

  async function check(
    label: string,
    ours: Uint8Array | Uint8ClampedArray,
    nodes: readonly DocumentNode[],
    coverage: Coverage,
    linear: boolean
  ) {
    let beyond = 0;
    let most = 0;
    for (const key of ['0,0', '1,0', '0,1', '1,1']) {
      const { read: pixels, readMask } = tileSources(key, read);
      const layers = shownLayers(nodes, coverage);
      const tile = quantized(await composeStack(layers, TILE_BYTES / 4, pixels, linear, undefined, readMask));
      const [tx, ty] = key.split(',').map(Number) as [number, number];
      for (let index = 0; index < TILE_BYTES; index++) {
        const at = ((ty * 256 + (index >> 10)) * SIDE + tx * 256) * 4 + (index % 1024);
        const difference = Math.abs(ours[at]! - tile[index]!);
        most = Math.max(most, difference);
        beyond += Number(difference > 2);
      }
    }

    const share = beyond / (SIDE * SIDE * 4);
    report(`${label}: ${(share * 100).toFixed(3)}% beyond 2 levels, at most ${most}`);
    if (share > 0.005) {
      failures.push(label);
    }
  }
}

type Coverage = Awaited<ReturnType<ReturnType<typeof createEffectCoverage>['update']>>['coverage'];

const SIDE = 512;
const camera = { x: 256, y: 256, zoom: 1, angle: 0, mirrored: false };
const read = async (data: TileData) => data as Uint8Array;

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
  blend: 'color-dodge',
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
  opacity: 0.7,
  color: [20, 90, 220],
  position: 'outside',
  size: 5,
  replaces: true
};
const overlay: LayerEffect = { kind: 'colorOverlay', blend: 'screen', opacity: 0.5, color };

const scenarios: Record<string, () => DocumentNode[]> = {
  'a shadow that shows through': () => [{ ...blob('styled', 1), effects: [{ ...shadow, knockedOut: false }] }],
  'every effect over one another': () => [
    {
      ...blob('styled', 1),
      blend: 'multiply',
      opacity: 0.8,
      effects: [
        shadow,
        glow,
        stroke,
        overlay,
        { ...glow, kind: 'innerGlow' },
        { ...shadow, kind: 'innerShadow' },
        { ...stroke, position: 'inside', opacity: 1 },
        { ...stroke, position: 'center', size: 3 }
      ]
    }
  ],
  'a masked layer at Fill 30%': () => [
    { ...blob('styled', 1), blend: 'linear-light', fill: 0.3, mask: halfMask, effects: [shadow, overlay] }
  ],
  'layers clipped to a layer with effects, one with its own': () => [
    { ...blob('styled', 1), effects: [shadow, { ...glow, kind: 'innerGlow' }] },
    { ...blob('clipped', 2), clipping: true, blend: 'screen', opacity: 0.8 },
    { ...blob('top', 3), clipping: true, effects: [shadow, stroke] }
  ],
  'a layer with effects clipped to a base that blends apart': () => [
    { ...blob('base', 1), clipsApart: true, effects: [shadow] },
    { ...blob('top', 2), clipping: true, effects: [shadow, stroke] },
    blob('above', 3)
  ],
  'a folder with a layer that has its own': () => [
    { ...blob('one', 1), parentId: 'folder', effects: [overlay] },
    { ...blob('two', 2), parentId: 'folder', opacity: 0.6 },
    {
      kind: 'group',
      id: 'folder',
      name: '',
      visible: true,
      opacity: 0.9,
      blend: 'pass-through',
      mask: { ...halfMask, id: 'folder-mask', inverted: true },
      effects: [shadow, stroke]
    }
  ]
};

/** A soft-edged shape around the corner of four tiles. */
function blob(id: string, seed: number): Layer {
  const center = 180 + seed * 40;
  return painted(id, (x, y) => {
    const alpha = (110 - Math.hypot(x - center, y - 250)) / (seed * 6);
    return [(x * seed) & 255, y & 255, (x + y + seed * 90) & 255, Math.round(Math.max(0, Math.min(1, alpha)) * 255)];
  });
}

const backdrop = painted('back', (x, y) => [120 + ((x >> 3) & 63), 90 + ((y >> 2) & 63), 180, x < 300 ? 255 : y & 255]);

function painted(id: string, colorAt: (x: number, y: number) => [number, number, number, number]): Layer {
  const tiles = new Map<string, TileData>();
  for (const [tx, ty] of [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1]
  ] as const) {
    const tile = new Uint8Array(TILE_BYTES);
    for (let index = 0; index < TILE_BYTES; index += 4) {
      const [r, g, b, a] = colorAt(tx * 256 + ((index >> 2) & 255), ty * 256 + (index >> 10));
      tile.set([Math.round((r * a) / 255), Math.round((g * a) / 255), Math.round((b * a) / 255), a], index);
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
  tiles: new Map([['0,0', packMaskTile(Uint8Array.from({ length: 65536 }, (_, index) => index >> 8))]])
};

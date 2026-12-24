import { createPaintRenderer } from '@app-game/paint-core/gpu/renderer';
import { TILE_BYTES, packTile } from '@app-game/paint-core/tilePixels';
import { type Projective } from '../../src/features/transform/projective';
import { placeRaster } from '../../src/features/transform/transformPlacement';
import { transformRaster, type TransformRaster } from '../../src/features/transform/transformRaster';
import { warpFromMatrix, type Warp } from '../../src/features/transform/warp';

/** Compare the actual GPU batches to CPU bicubic sampling across negative origins, seams and missing tiles. */
export async function verifyTransform(report: (message: string) => void) {
  const errors: string[] = [];
  const renderer = await createPaintRenderer(new OffscreenCanvas(256, 256), (message) => errors.push(message));
  try {
    const tiles = new Map<string, Uint8Array>();
    for (let column = -9; column <= 9; column++) {
      if (!column) {
        continue;
      }
      const tile = new Uint8Array(TILE_BYTES);
      for (let i = 0; i < 256 * 32; i++) {
        tile.set([(i + column) & 127, (i >>> 4) & 127, column + 32, 128 + (i & 127)], i * 4);
      }
      tiles.set(`${column},-1`, packTile(tile));
    }
    const raster = (await transformRaster(tiles, 4))!;
    const angle = 0.21;
    const a = Math.cos(angle),
      b = Math.sin(angle);
    const transforms: Projective[] = [
      [1, 0, 0.5, 0, 1, -1.25, 0, 0, 1],
      [a, -b, 15, b, a, 27, 0, 0, 1],
      [-1.5, 0, 32, 0, 1.125, 0, 0, 0, 1]
    ];
    for (const matrix of transforms) {
      await compare(raster, matrix);
    }

    const identity: Projective = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const curved = warpFromMatrix(raster.bounds, identity);
    curved[5]!.y -= 62;
    curved[6]!.x += 98;
    await compare(raster, identity, curved);

    const coverage = new Uint8Array(256 * 256).fill(160);
    const mask = (await transformRaster(new Map([['0,0', coverage]]), 1))!;
    await compare(mask, transforms[0]!);
    mask.bounds = { left: 4, top: 3, right: 250, bottom: 251 };
    const folded = warpFromMatrix(mask.bounds, identity);
    for (const [i, point] of folded.entries()) {
      point.x = [0, 380, -75, 260][i % 4]!;
    }
    await compare(mask, identity, folded);

    // Semitransparent color on both sides of a fold checks compositing order.
    const color = new Uint8Array(TILE_BYTES);
    for (let i = 0; i < color.length; i += 4) {
      color[i] = (i >> 3) & 127;
      color[i + 3] = 128;
    }
    const translucent = (await transformRaster(new Map([['0,0', color]]), 4))!;
    await compare(translucent, identity, folded);

    const compressed = warpFromMatrix(raster.bounds, [0.05, 0, 0, 0, 1, 0, 0, 0, 1]);
    const fallback = await placeRaster(raster, { matrix: identity, warp: compressed, interpolation: 'smooth' });
    if (
      await renderer.resampleTiles(raster, fallback.mapping, fallback.targets, () => {
        throw new Error('Unexpected partial GPU result');
      })
    ) {
      throw new Error('Wide source footprint did not fall back to CPU sampling.');
    }
    if (errors.length) {
      throw new Error(errors.join('\n'));
    }
    report('GPU transform and warp batches match the CPU to one channel value.');

    async function compare(source: TransformRaster, matrix: Projective, warp?: Warp) {
      const placement = await placeRaster(source, { matrix, warp, interpolation: 'smooth' });
      const outputs = new Map<string, Uint8Array>();
      const applied = await renderer.resampleTiles(source, placement.mapping, placement.targets, (key, pixels) =>
        outputs.set(key, pixels.slice())
      );
      if (!applied || outputs.size !== placement.targets.size || outputs.size < (source === raster ? 16 : 1)) {
        throw new Error('The tiled GPU transform did not complete every batch.');
      }
      for (const [key, actual] of outputs) {
        const expected = new Uint8Array(256 * 256 * source.channels);
        await placement.draw(key, expected);
        for (let i = 0; i < expected.length; i++) {
          // Taps are float32 on the GPU. Half-byte ties may round either way.
          const value = actual[i * (4 / source.channels)]!;
          if (Math.abs(expected[i]! - value) > 1) {
            throw new Error(`Transform tile ${key} byte ${i}: GPU ${value}, CPU ${expected[i]}`);
          }
        }
      }
    }
  } finally {
    renderer.destroy();
  }
}

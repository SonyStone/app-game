import { TILE_SIZE } from './brush';
import { blendHow, compositePixel, type BlendHow } from './blendMath';
import type { BlendMode, Layer } from './document';
import { coverageFactors, maskCoverage, maskPixels, type LayerMask } from './layerMask';
import { composeStack, compositePixels, normalized, quantized, tileSources } from './layerStack';
import { shownLayers, shownMask, type EffectCoverage } from './layerTree';
import { TILE_BYTES, packTile, unpackTile, type TileData } from './tilePixels';

/**
 * Composites one tile of an upper layer onto the same tile of the layer below, as the display does
 * (`@app-game/paint-gpu/layerComposite`): the upper layer's `blend` and `opacity` apply, the lower layer's pixels
 * are the base on their own. Tiles are premultiplied sRGB RGBA8, `undefined` when absent. Returns the merged tile, or
 * `undefined` when it is fully transparent. Keep the math in step with the shader; the `layer-merge` GPU verification
 * compares the display before and after a merge.
 *
 * The merged layer looks the same as the two layers wherever the lower layer is opaque, and everywhere when both are
 * Normal, apart from 8-bit rounding. Otherwise,
 * where the lower layer is translucent, the upper layer has been blended with it alone rather than with everything
 * below, so the result can differ; Photoshop's Merge Down has the same limitation.
 *
 * With `clip`, the upper layer is clipped: its alpha is multiplied by the alpha of `clip.base`, the clipping base
 * layer's own tile (`undefined` where the base is transparent), as the shader does with its `clip` texture. With
 * `linear`, the document's `linearBlending`, both colors are decoded from sRGB before blending and the result encoded
 * again, as the shader does for every mode. `extra` holds the upper layer's `fill` and `alphaFills`, and `origin`,
 * the document pixel of the tile's corner, which places Dissolve's grain. `within` keeps the upper layer inside the
 * shape of `clip.base`, as `compositePixels` does.
 */
export function mergeTilePixels(
  lower: Uint8Array | undefined,
  upper: Uint8Array,
  blend: BlendMode,
  opacity: number,
  clip?: { base: Uint8Array | undefined },
  linear = false,
  extra: Pick<Layer, 'fill' | 'alphaFills'> & { origin?: { x: number; y: number }; within?: boolean } = {}
): Uint8Array | undefined {
  if (extra.within && clip) {
    const image = compositePixels(lower ? normalized(lower) : new Float32Array(TILE_BYTES), normalized(upper), {
      how: blendHow({ blend, opacity, fill: extra.fill, alphaFills: extra.alphaFills }),
      linear,
      clip: clip.base ? normalized(clip.base) : new Float32Array(TILE_BYTES),
      within: true,
      origin: extra.origin
    });
    const pixels = quantized(image);
    return hasAlpha(pixels) ? pixels : undefined;
  }

  const result = new Uint8Array(TILE_BYTES);
  const how: BlendHow = blendHow({ blend, opacity, fill: extra.fill, alphaFills: extra.alphaFills });
  const { x, y } = extra.origin ?? { x: 0, y: 0 };
  let covered = false;
  for (let index = 0; index < TILE_BYTES; index += 4) {
    const base = pixel(lower, index);
    const source = pixel(upper, index);
    const at = index / 4;
    let out = linear ? decodePremultiplied(base) : base;
    compositePixel(
      out,
      linear ? decodePremultiplied(source) : source,
      how,
      x + (at % TILE_SIZE),
      y + Math.floor(at / TILE_SIZE),
      clip ? pixel(clip.base, index)[3] : 1
    );
    if (linear) {
      out = encodePremultiplied(out);
    }

    for (let channel = 0; channel < 4; channel++) {
      result[index + channel] = Math.round(Math.min(1, Math.max(0, out[channel]!)) * 255);
    }

    covered ||= result[index + 3]! > 0;
  }

  return covered ? result : undefined;
}

/**
 * The lower layer's new tiles when raster `upper` merges down into raster `lower`, for `mergeDown` of the document.
 * Each layer's enabled mask is baked into its pixels first (`maskPixels`), so the merged layer, which has no mask,
 * looks as the two did; a disabled mask had no effect and is dropped. The upper layer is then composited with
 * `mergeTilePixels`, clipped to the lower layer's masked pixels when `clipped`, and `within` their shape when the two
 * also blend as one (`blendsWithClipped`). Covers every tile of the upper layer and, when the lower layer has an enabled mask or the upper one is an adjustment, every tile of the lower layer; `undefined` removes a tile. `read`
 * loads a tile version that may be in storage. Each packed result is staged before the next read.
 */
export async function mergeDownTiles<T extends TileData>(
  upper: Pick<Layer, 'tiles' | 'blend' | 'opacity' | 'fill' | 'alphaFills' | 'adjustment' | 'mask'>,
  lower: Pick<Layer, 'tiles' | 'mask' | 'opacity' | 'fill'>,
  options: {
    clipped: boolean;
    within?: boolean;
    linear: boolean;
    read: (data: TileData) => Promise<Uint8Array>;
    stage: (packed: Uint8Array) => Promise<T>;
  }
): Promise<Map<string, T | undefined>> {
  const { adjustment } = upper;
  const keys = new Set(upper.tiles.keys());
  const strength = lower.opacity * (lower.fill ?? 1);
  if (shownMask(lower) || strength !== 1 || adjustment) {
    for (const key of lower.tiles.keys()) {
      keys.add(key);
    }
  }

  const merged = new Map<string, T | undefined>();
  for (const key of keys) {
    const clippingBase = await maskedTile(lower, key, options.read);
    const base = clippingBase && strength > 0
      ? strength === 1 ? clippingBase : clippingBase.map(value => Math.round(value * strength))
      : undefined;
    if (adjustment) {
      const mask = shownMask(upper);
      const factors = mask && coverageFactors(await coverageAt(mask, key, options.read), mask.inverted);
      const how = { ...blendHow(upper), adjustment };
      const pixels = base && quantized(compositePixels(normalized(base), undefined, { how, linear: options.linear, factors }));
      merged.set(key, pixels && (await options.stage(packTile(pixels))));
      continue;
    }

    const top = await maskedTile(upper, key, options.read);
    const pixels = top
        ? mergeTilePixels(
            base,
            top,
            upper.blend,
            upper.opacity,
            options.clipped ? { base: clippingBase } : undefined,
            options.linear,
            { fill: upper.fill, alphaFills: upper.alphaFills, origin: tileOrigin(key), within: options.within }
          )
        : base;
    merged.set(key, pixels && await options.stage(packTile(pixels)));
  }

  return merged;
}

/**
 * The lower layer's new tiles when `upper` or `lower` has effects, which become a part of the pixels: the two layers
 * composited on their own, `upper` clipped to `lower` when `clipped`, in every tile that they or their effects, by
 * `coverage`, reach. The mode of `lower` is left to the merged layer. `read` and `stage` are as for `mergeDownTiles`.
 */
export async function mergeStyledTiles<T extends TileData>(
  upper: Layer,
  lower: Layer,
  options: {
    clipped: boolean;
    coverage: EffectCoverage;
    linear: boolean;
    read: (data: TileData) => Promise<Uint8Array>;
    stage: (packed: Uint8Array) => Promise<T>;
  }
): Promise<Map<string, T | undefined>> {
  const { clipped, coverage, linear, read, stage } = options;
  const layers = shownLayers(
    [
      { ...lower, blend: 'normal', clipping: false, parentId: undefined },
      { ...upper, clipping: clipped, parentId: undefined }
    ],
    coverage
  );
  const keys = new Set([...upper.tiles.keys(), ...lower.tiles.keys()]);
  for (const { id } of [upper, lower]) {
    for (const { tiles } of coverage.get(id) ?? []) {
      for (const key of tiles.keys()) {
        keys.add(key);
      }
    }
  }

  const merged = new Map<string, T | undefined>();
  for (const key of keys) {
    const sources = tileSources(key, (data) => (data instanceof Uint8Array ? data : read(data)));
    const image = await composeStack(
      layers,
      TILE_BYTES / 4,
      sources.read,
      linear,
      undefined,
      sources.readMask,
      undefined,
      { origin: tileOrigin(key) }
    );
    const pixels = quantized(image);
    merged.set(key, hasAlpha(pixels) ? await stage(packTile(pixels)) : undefined);
  }

  return merged;
}

/**
 * The tiles of raster `layer` that change when its mask, enabled or not, is multiplied into its pixels, for
 * `applyMask` of the document: each with the pixels `maskPixels` gives, `undefined` where nothing is left. Stages each packed result before reading another tile.
 */
export async function appliedMaskTiles<T extends TileData>(
  layer: Pick<Layer, 'tiles'> & { mask: LayerMask },
  read: (data: TileData) => Promise<Uint8Array>,
  stage: (packed: Uint8Array) => Promise<T>
): Promise<Map<string, T | undefined>> {
  const result = new Map<string, T | undefined>();
  for (const [key, data] of layer.tiles) {
    const pixels = unpackTile(await read(data));
    const masked = maskPixels(pixels, await coverageAt(layer.mask, key, read), layer.mask.inverted);
    if (masked.every((value, index) => value === pixels[index])) {
      continue;
    }

    result.set(key, hasAlpha(masked) ? await stage(packTile(masked)) : undefined);
  }

  return result;
}

/** The pixels of `layer` at `key` with its enabled mask baked in, `undefined` where it has none left. */
async function maskedTile(
  layer: Pick<Layer, 'tiles' | 'mask'>,
  key: string,
  read: (data: TileData) => Promise<Uint8Array>
): Promise<Uint8Array | undefined> {
  const data = layer.tiles.get(key);
  if (!data) {
    return undefined;
  }

  const pixels = unpackTile(await read(data));
  const mask = shownMask(layer);
  if (!mask) {
    return pixels;
  }

  const masked = maskPixels(pixels, await coverageAt(mask, key, read), mask.inverted);
  return hasAlpha(masked) ? masked : undefined;
}

/** The stored coverage of `mask` at tile `key`. */
async function coverageAt(mask: LayerMask, key: string, read: (data: TileData) => Promise<Uint8Array>) {
  const data = mask.tiles.get(key);
  return maskCoverage(data && (await read(data)), mask.outside);
}

function hasAlpha(pixels: Uint8Array) {
  for (let index = 3; index < pixels.length; index += 4) {
    if (pixels[index]) {
      return true;
    }
  }

  return false;
}

/** The document pixel of the corner of tile `key`. */
export function tileOrigin(key: string): { x: number; y: number } {
  const [x, y] = key.split(',').map(Number) as [number, number];
  return { x: x * TILE_SIZE, y: y * TILE_SIZE };
}

type Rgba = [number, number, number, number];

function pixel(tile: Uint8Array | undefined, index: number): Rgba {
  if (!tile) {
    return [0, 0, 0, 0];
  }

  return [tile[index]! / 255, tile[index + 1]! / 255, tile[index + 2]! / 255, tile[index + 3]! / 255];
}

/** `decodePremultiplied` from `@app-game/paint-gpu/colorMixing`: premultiplied sRGB to premultiplied linear light. */
function decodePremultiplied([r, g, b, a]: Rgba): Rgba {
  if (a <= 0) {
    return [0, 0, 0, 0];
  }

  return [decodeChannel(clamp01(r / a)) * a, decodeChannel(clamp01(g / a)) * a, decodeChannel(clamp01(b / a)) * a, a];
}

/** `encodePremultiplied` from `@app-game/paint-gpu/colorMixing`: premultiplied linear light back to premultiplied sRGB. */
function encodePremultiplied([r, g, b, a]: Rgba): Rgba {
  if (a <= 0) {
    return [0, 0, 0, 0];
  }

  return [encodeChannel(clamp01(r / a)) * a, encodeChannel(clamp01(g / a)) * a, encodeChannel(clamp01(b / a)) * a, a];
}

function clamp01(value: number) {
  return Math.min(1, Math.max(0, value));
}

/** sRGB transfer function, as in `@app-game/paint-gpu/colorMixing`. */
function decodeChannel(value: number) {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function encodeChannel(value: number) {
  return value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
}

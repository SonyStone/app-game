import { TILE_SIZE } from '@app-game/paint-core/brush';
import type { BlendMode } from '@app-game/paint-core/document';
import { mergeTilePixels } from '@app-game/paint-core/layerMerge';

/**
 * A preview of a layer blend mode, as the canvas would show it: a small landscape on the layer below, whose left half
 * stays as it is and whose right half lies under a warm upper layer, merged with `mergeTilePixels`, the CPU port of the
 * display's composite. The landscape is the same on both sides, so that the halves read as before and after, and it
 * has what the modes tell apart: white, black, a light and a dark of one hue, and quiet and strong colors. The upper
 * layer runs from a light yellow to a deep red, for the modes that ask how light it is, and starts with a soft edge,
 * where Dissolve shows its grain. In linear light with `linear`, as the document blends.
 *
 * Returns opaque RGBA of {@link blendPreviewSize}, which the caller leaves as it is: every preview is drawn once and
 * kept, so that a list of all modes opens at once the next time.
 */
export function blendPreview(mode: BlendMode, linear = false): Uint8ClampedArray<ArrayBuffer> {
  const key = `${mode} ${linear}`;
  const drawn = previews.get(key);
  if (drawn) {
    return drawn;
  }

  layers ??= { lower: tile(landscape), upper: tile(warmth) };
  const merged = mergeTilePixels(layers.lower, layers.upper, mode, 1, undefined, linear)!;
  const { width, height } = blendPreviewSize;
  const image = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = y * TILE_SIZE * 4;
    image.set(merged.subarray(row, row + width * 4), y * width * 4);
  }

  previews.set(key, image);
  return image;
}

/** Pixels of a blend preview, three by two. */
export const blendPreviewSize = { width: 240, height: 160 };

/** The previews drawn so far, by mode and light: 150 KB each. */
const previews = new Map<string, Uint8ClampedArray<ArrayBuffer>>();

/** The two layers, made on first use. */
let layers: { lower: Uint8Array; upper: Uint8Array } | undefined;

/** A premultiplied tile painted by `paint`, which gives the color, 0–255, and the alpha, 0–1, at a preview's pixel. */
function tile(paint: (x: number, y: number) => readonly [Color, number]) {
  const pixels = new Uint8Array(TILE_SIZE * TILE_SIZE * 4);
  for (let y = 0; y < blendPreviewSize.height; y++) {
    for (let x = 0; x < blendPreviewSize.width; x++) {
      const [color, alpha] = paint(x + 0.5, y + 0.5);
      const index = (y * TILE_SIZE + x) * 4;
      color.forEach((channel, offset) => {
        pixels[index + offset] = Math.round(channel * alpha);
      });
      pixels[index + 3] = Math.round(alpha * 255);
    }
  }

  return pixels;
}

type Color = readonly [number, number, number];

/** The lower layer: a sky with a white sun over hills, a green meadow and a nearly black foreground, mirrored. */
function landscape(x: number, y: number): readonly [Color, number] {
  const across = Math.abs(x - blendPreviewSize.width / 2);
  const ridge = Math.min(54 + across, 78 + Math.abs(across - 78) * 0.9);
  const color: Color =
    y > 148 - Math.sqrt(Math.max(0, 1 - (across / 210) ** 2)) * 12
      ? [16, 22, 30]
      : y > 126 - Math.sqrt(Math.max(0, 1 - (across / 180) ** 2)) * 14
        ? [58, 128, 78]
        : y > ridge
          ? [134, 104, 156]
          : Math.hypot(across, y - 38) < 25
            ? [255, 253, 244]
            : mix([52, 112, 184], [252, 230, 198], y / 112);
  return [color, 1];
}

/** The upper layer: the right half in a warm light, from yellow at the top to a deep red at the bottom. */
function warmth(x: number, y: number): readonly [Color, number] {
  const { width, height } = blendPreviewSize;
  return [mix([255, 196, 84], [206, 62, 34], y / height), clamp((x - width / 2 + softness) / (2 * softness))];
}

/** Half the width of the upper layer's soft edge, in the preview's pixels. */
const softness = 12;

function mix(from: Color, to: Color, part: number): Color {
  const share = clamp(part);
  return [0, 1, 2].map((index) => from[index]! + (to[index]! - from[index]!) * share) as unknown as Color;
}

function clamp(value: number) {
  return Math.min(1, Math.max(0, value));
}

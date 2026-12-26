import { TILE_SIZE } from '@app-game/paint-core/brush';
import type { BlendMode } from '@app-game/paint-core/document';
import { mergeTilePixels } from '@app-game/paint-core/layerMerge';

/**
 * A preview of a layer blend mode, as the canvas would show it: a brush stroke on the upper layer across a lit ball on
 * the layer below, merged with `mergeTilePixels`, the CPU port of the display's composite. The ball and the ground
 * behind it run from light to dark, one in a warm color and the other in gray, so that a single stroke meets the
 * lights, the shadows and the neutrals a mode tells apart, and the ball above and below the stroke stays as it was, to
 * compare with. The stroke is blue, the ball's opposite, and thins out at its end, where Dissolve shows its grain. In
 * linear light with `linear`, as the document blends.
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

  layers ??= { ball: tile(ball), stroke: tile(stroke(encodedBlues)), linearStroke: tile(stroke(linearBlues)) };
  const upper = linear ? layers.linearStroke : layers.stroke;
  const merged = mergeTilePixels(layers.ball, upper, mode, 1, undefined, linear)!;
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

/** The two layers, made on first use, with a stroke for either light. */
let layers: { ball: Uint8Array; stroke: Uint8Array; linearStroke: Uint8Array } | undefined;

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

/** The lower layer: a ball lit from the upper left, on a ground from white to nearly black. */
function ball(x: number, y: number): readonly [Color, number] {
  const { width, height } = blendPreviewSize;
  const [across, down] = [x - width / 2, y - height / 2];
  const radius = 68;
  const shade = Math.hypot(across + radius * 0.4, down + radius * 0.45) / (radius * 1.6);
  const color = mix(ramp(groundColors, x / width), ramp(ballColors, shade), radius + 0.5 - Math.hypot(across, down));
  return [color, 1];
}

/** The ground from the left to the right. */
const groundColors: readonly Color[] = [
  [246, 241, 232],
  [141, 144, 150],
  [23, 24, 28]
];

/** The ball from its light to its shadow, not so strong a color that Saturation would have nothing to add. */
const ballColors: readonly Color[] = [
  [255, 245, 226],
  [236, 160, 88],
  [184, 98, 46],
  [64, 26, 14]
];

/**
 * The upper layer: an arched stroke that starts round and grows thinner and fainter towards its end, in a color that
 * runs from the first to the second of `blues`.
 */
function stroke([from, to]: readonly [Color, Color]) {
  return (x: number, y: number): readonly [Color, number] => {
    const start = 8;
    const length = blendPreviewSize.width - 2 * start;
    const along = clamp((x - start) / length);
    const middle = 104 - 140 * along * (1 - along);
    const slope = (-140 * (1 - 2 * along)) / length;
    const tip = Math.sqrt(1 - (1 - clamp(along / 0.12)) ** 2);
    const halfWidth = 28 * tip * (1 - 0.3 * along);
    const edge = clamp(halfWidth + 0.5 - Math.abs(y - middle) / Math.hypot(1, slope));
    return [mix(from, to, along), x < start ? 0 : edge * clamp((1 - along) / 0.2)];
  };
}

/** The stroke for encoded colors, about as dark as light, so that neither the burns nor the dodges run out at once. */
const encodedBlues = [
  [24, 78, 190],
  [38, 112, 214]
] as const;

/** The stroke for linear light, whose middle lies at a lighter color: 188 of 255. */
const linearBlues = [
  [90, 170, 240],
  [120, 200, 255]
] as const;

/** The color at `part`, 0–1, of a gradient through evenly spaced `colors`. */
function ramp(colors: readonly Color[], part: number): Color {
  const position = clamp(part) * (colors.length - 1);
  const index = Math.min(colors.length - 2, Math.floor(position));
  return mix(colors[index]!, colors[index + 1]!, position - index);
}

function mix(from: Color, to: Color, part: number): Color {
  const share = clamp(part);
  return [0, 1, 2].map((index) => from[index]! + (to[index]! - from[index]!) * share) as unknown as Color;
}

function clamp(value: number) {
  return Math.min(1, Math.max(0, value));
}

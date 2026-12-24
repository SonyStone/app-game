import {
  dissolveIndex,
  dissolveNoise,
  dissolveStages,
  fillShapesBlend,
  type BlendMode
} from '@app-game/paint-gpu/blendModes';

/**
 * Composites premultiplied `source`, its alpha scaled by `coverage`, 0–1, onto premultiplied `base`, in place, as
 * `compositeFragment` and `blendFragment` of `@app-game/paint-gpu` do. `x` and `y` are the document pixel, which only Dissolve reads. Both colors are already in
 * the space the document blends in.
 */
export function compositePixel(
  base: number[],
  source: readonly number[],
  how: BlendHow,
  x: number,
  y: number,
  coverage = 1
) {
  const { mode } = how;
  const { opacity } = how;
  let { fill } = how;
  const ba = base[3]!;
  const own = source[3]!;
  const alpha = own * coverage;
  if (alpha <= 0 || opacity <= 0 || fill <= 0) {
    return;
  }

  if (mode === 'dissolve') {
    if (
      !settles(alpha, x, y, dissolveStages.shape) ||
      !settles(opacity, x, y, dissolveStages.opacity) ||
      !settles(fill, x, y, dissolveStages.fill)
    ) {
      return;
    }

    for (let channel = 0; channel < 3; channel++) {
      base[channel] = source[channel]! / own;
    }

    base[3] = 1;
    return;
  }

  let weight = alpha * opacity;
  if (how.alphaFills && fillShapesBlend(mode)) {
    fill *= own;
    weight = coverage * opacity;
  }

  // Fill is one more opacity except where it acts inside the blend.
  if (fill !== 1 && !fillShapesBlend(mode)) {
    weight *= fill;
    fill = 1;
  }

  const divisor = Math.max(ba, 0.000001);
  const cb: Rgb = [base[0]! / divisor, base[1]! / divisor, base[2]! / divisor];
  const cs: Rgb = [source[0]! / own, source[1]! / own, source[2]! / own];
  const blend = blendColor(mode, cb, cs, fill);
  for (let channel = 0; channel < 3; channel++) {
    const blended = blend[channel]!;
    base[channel] = base[channel]! * (1 - weight) + (cs[channel]! * fill * (1 - ba) + blended * ba) * weight;
  }

  base[3] = fill === 1 ? weight + ba * (1 - weight) : ba * (1 - weight) + (ba + fill * (1 - ba)) * weight;
}

/**
 * Recolors premultiplied `base` in place with `color`, the straight color an adjustment makes of it, blended as `how`
 * says at `coverage`, 0–1. The alpha of `base` stays. Both colors are in the space the document blends in.
 */
export function adjustPixel(base: number[], color: Rgb, how: BlendHow, coverage: number) {
  const ba = base[3]!;
  let weight = coverage * how.opacity;
  let { fill } = how;
  if (ba <= 0 || weight <= 0 || fill <= 0) {
    return;
  }

  if (!fillShapesBlend(how.mode)) {
    weight *= fill;
    fill = 1;
  }

  const cb: Rgb = [base[0]! / ba, base[1]! / ba, base[2]! / ba];
  const blend = blendColor(how.mode, cb, color, fill);
  for (let channel = 0; channel < 3; channel++) {
    base[channel] = (cb[channel]! + (blend[channel]! - cb[channel]!) * weight) * ba;
  }
}

/**
 * How a layer or folder composites: its mode, opacity and Fill, the last two from 0 to 1, and `alphaFills` of
 * `Layer`.
 */
export type BlendHow = { mode: BlendMode; opacity: number; fill: number; alphaFills?: boolean };

/** The settings a layer or folder composites with; a missing Fill is full. */
export function blendHow(node: { blend: string; opacity: number; fill?: number; alphaFills?: true }): BlendHow {
  return { mode: node.blend as BlendMode, opacity: node.opacity, fill: node.fill ?? 1, alphaFills: !!node.alphaFills };
}

type Rgb = [number, number, number];

/** Straight `cs` over opaque `cb` in `mode`; `fill` only acts in the modes that take it inside the blend. */
function blendColor(mode: BlendMode, cb: Rgb, cs: Rgb, fill: number): Rgb {
  const whole = wholeColor[mode as keyof typeof wholeColor];
  if (whole) {
    return whole(cb, cs);
  }

  const channel = channelBlends[mode as keyof typeof channelBlends];
  return [channel(cb[0], cs[0], fill), channel(cb[1], cs[1], fill), channel(cb[2], cs[2], fill)];
}

/** Whether Dissolve keeps a pixel with coverage `value`, 0–1, at `x`, `y` in the stage with origin `stage`. */
function settles(value: number, x: number, y: number, stage: readonly [number, number]) {
  return dissolveNoise()[dissolveIndex(x, y, stage)]! <= value * 255 + 0.5;
}

/** One channel of source `s` over opaque backdrop `b`, 0–1, with the Fill of the modes that take it inside the blend. */
const channelBlends: Record<
  Exclude<BlendMode, keyof typeof wholeColor>,
  (b: number, s: number, fill: number) => number
> = {
  normal: (_b, s) => s,
  dissolve: (_b, s) => s,
  multiply: (b, s) => b * s,
  screen: (b, s) => 1 - (1 - b) * (1 - s),
  overlay: (b, s) => (b > 0.5 ? 1 - 2 * (1 - b) * (1 - s) : 2 * b * s),
  darken: (b, s) => Math.min(b, s),
  lighten: (b, s) => Math.max(b, s),
  'color-burn': (b, s, fill) => burn(b, 1 - (1 - s) * fill),
  'linear-burn': (b, s, fill) => Math.max(b - (1 - s) * fill, 0),
  'color-dodge': (b, s, fill) => dodge(b, s * fill),
  'linear-dodge': (b, s, fill) => Math.min(b + s * fill, 1),
  'soft-light': (b, s) => {
    if (s < 0.5) {
      return b - (1 - 2 * s) * b * (1 - b);
    }

    const curve = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
    return b + (2 * s - 1) * (curve - b);
  },
  'hard-light': (b, s) => (s <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s)),
  'vivid-light': (b, s, fill) => {
    if (fill >= 1 && (s <= 0 || s >= 1)) {
      return s <= 0 ? 0 : 1;
    }

    return s < 0.5 ? burn(b, 1 - (1 - 2 * s) * fill) : dodge(b, (2 * s - 1) * fill);
  },
  'linear-light': (b, s, fill) => clamp01(b + (2 * s - 1) * fill),
  'pin-light': (b, s) => (s < 0.5 ? Math.min(b, 2 * s) : Math.max(b, 2 * s - 1)),
  'hard-mix': (b, s, fill) => {
    if (fill >= 1) {
      // Photoshop lets an exact sum of 255 through only in the lower half; half a level absorbs float rounding.
      return b + s > (s < 0.5 ? 0.99804 : 1.00196) ? 1 : 0;
    }

    const k = (fill * 254) / 255;
    return clamp01((b + s * k - k) / (1 - k));
  },
  difference: (b, s, fill) => Math.abs(b - s * fill),
  exclusion: (b, s) => b + s - 2 * b * s,
  subtract: (b, s) => Math.max(b - s, 0),
  divide: (b, s) => (s <= 0 ? Number(b > 0) : Math.min(b / s, 1))
};

/** The modes that blend the three channels together. */
const wholeColor = {
  'darker-color': (b: Rgb, s: Rgb) => (luminance(s) < luminance(b) ? s : b),
  'lighter-color': (b: Rgb, s: Rgb) => (luminance(s) > luminance(b) ? s : b),
  hue: (b: Rgb, s: Rgb) => withLuminance(withSaturation(s, chroma(b)), luminance(b)),
  saturation: (b: Rgb, s: Rgb) => withLuminance(withSaturation(b, chroma(s)), luminance(b)),
  color: (b: Rgb, s: Rgb) => withLuminance(s, luminance(b)),
  luminosity: (b: Rgb, s: Rgb) => withLuminance(b, luminance(s))
} satisfies Partial<Record<BlendMode, (b: Rgb, s: Rgb) => Rgb>>;

function burn(b: number, s: number) {
  return s <= 0 ? Number(b >= 1) : 1 - Math.min((1 - b) / s, 1);
}

function dodge(b: number, s: number) {
  return s >= 1 ? Number(b > 0) : Math.min(b / (1 - s), 1);
}

function luminance([r, g, b]: Rgb) {
  return 0.3 * r + 0.59 * g + 0.11 * b;
}

function chroma(color: Rgb) {
  return Math.max(...color) - Math.min(...color);
}

function withSaturation(color: Rgb, saturation: number): Rgb {
  const low = Math.min(...color);
  const range = chroma(color);
  return range <= 0.00001 ? [0, 0, 0] : (color.map((value) => ((value - low) * saturation) / range) as Rgb);
}

/** `color` moved to luminance `target`, then pulled towards it until every channel is within 0–1. */
function withLuminance(color: Rgb, target: number): Rgb {
  const shift = target - luminance(color);
  let shifted = color.map((value) => value + shift) as Rgb;
  const low = Math.min(...shifted);
  const high = Math.max(...shifted);
  if (low < 0) {
    shifted = shifted.map((value) => target + ((value - target) * target) / (target - low)) as Rgb;
  }

  if (high > 1) {
    shifted = shifted.map((value) => target + ((value - target) * (1 - target)) / (high - target)) as Rgb;
  }

  return shifted;
}

function clamp01(value: number) {
  return Math.min(1, Math.max(0, value));
}

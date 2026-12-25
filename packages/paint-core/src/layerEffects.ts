import { blendModes, type BlendMode } from '@app-game/paint-gpu/blendModes';
import type { PsdLayerEffect } from '@app-game/psd';
import { z } from 'zod';
import type { LayerMask } from './layerMask';
import { paintBlend, psdBlend } from './psdBlend';

/**
 * A layer effect of one color that Paint draws, as Photoshop's Layer Style dialog sets it: a shadow, a glow, Satin, a
 * stroke or a Color Overlay. It follows the shape of its layer or folder, alpha times mask, and is never part of the
 * pixels: `effectCoverage` derives where it paints, and `EffectCoat` is what the compositors read.
 */
export type LayerEffect = WithBlend<PsdLayerEffect>;

/** Distributes over the kinds of effect, so that each keeps its own settings. */
type WithBlend<Effect> = Effect extends PsdLayerEffect ? Omit<Effect, 'blend'> & { blend: BlendMode } : never;

/** What the canvas calls each effect. */
export const effectNames: Record<LayerEffect['kind'], string> = {
  dropShadow: 'Drop Shadow',
  outerGlow: 'Outer Glow',
  stroke: 'Stroke',
  colorOverlay: 'Color Overlay',
  satin: 'Satin',
  innerGlow: 'Inner Glow',
  innerShadow: 'Inner Shadow'
};

/** The effect the codec read or takes, in Paint's terms and back. */
export const fromPsdEffect = ({ blend, ...effect }: PsdLayerEffect) =>
  ({ ...effect, blend: paintBlend(blend) }) as LayerEffect;
export const toPsdEffect = ({ blend, ...effect }: LayerEffect) =>
  ({ ...effect, blend: psdBlend(blend) }) as PsdLayerEffect;

/**
 * One effect ready to composite: a color painted at `coverage`. The layer's own pixels lie between the stages:
 * `outside` coats paint what is under the layer and show around its shape, `inside` ones paint the layer's pixels and
 * show within it, and `top` ones paint over the two.
 */
export type EffectCoat = {
  effect: LayerEffect;
  stage: 'outside' | 'inside' | 'top';
  /** Paints its color into what lies under the layer and replaces what it covers with the result, as strokes do. */
  replaces: boolean;
  /** An `outside` coat that also shows through the layer's own pixels, where those are not opaque. */
  showsThrough: boolean;
  /** Where it paints, before its opacity. Derived from the layer's shape and never saved. */
  coverage: LayerMask;
};

/** The coats of the `effects` that are on, bottom first, each with its coverage of the same index. */
export function effectCoats(effects: readonly LayerEffect[], coverage: readonly LayerMask[]): EffectCoat[] {
  return effects.flatMap((effect, index) =>
    effect.hidden
      ? []
      : {
          effect,
          stage: stageOf(effect),
          replaces: effect.kind === 'stroke' && effect.replaces,
          showsThrough: effect.kind === 'dropShadow' && !effect.knockedOut,
          coverage: coverage[index]!
        }
  );
}

/** `effects` in the order Photoshop paints them, whatever order they were added in; several of a kind keep theirs. */
export function orderEffects(effects: readonly LayerEffect[]): LayerEffect[] {
  const rank = (effect: LayerEffect) =>
    paintOrder.indexOf(effect.kind === 'stroke' ? `stroke-${effect.position}` : effect.kind);
  return [...effects].sort((a, b) => rank(a) - rank(b));
}

const paintOrder = [
  'dropShadow',
  'outerGlow',
  'stroke-outside',
  'colorOverlay',
  'satin',
  'innerGlow',
  'innerShadow',
  'stroke-inside',
  'stroke-center'
];

/** The kinds of effect a painting program offers to add, the most used first. Satin is only kept and edited. */
export const newEffectKinds = [
  'dropShadow',
  'stroke',
  'outerGlow',
  'innerShadow',
  'innerGlow',
  'colorOverlay'
] as const satisfies readonly LayerEffect['kind'][];

/**
 * A new effect of `kind` that shows at once on what `color`, the brush's, painted: shadows are black, an Outer Glow is
 * of the color, and what lies on or along the paint is of a lighter or darker tone of it.
 */
export function newEffect(kind: (typeof newEffectKinds)[number], color: LayerEffect['color']): LayerEffect {
  const curve = { smoothContour: false, noise: 0, spread: 0 };
  const shadow = { ...curve, color: [0, 0, 0] as [number, number, number], angle: 120, globalLight: false };
  const tone = contrastingTone(color);
  const glow = { ...curve, blend: 'normal' as const, precise: false, range: 50, fromCenter: false };
  switch (kind) {
    case 'dropShadow':
      return { ...shadow, kind, blend: 'multiply', opacity: 0.5, distance: 10, size: 16, knockedOut: true };
    case 'innerShadow':
      return { ...shadow, kind, blend: 'multiply', opacity: 0.5, distance: 6, size: 12, knockedOut: true };
    case 'outerGlow':
      return { ...glow, kind, color, opacity: 0.8, size: 24 };
    case 'innerGlow':
      return { ...glow, kind, color: tone, opacity: 0.8, size: 16 };
    case 'stroke':
      return { kind, blend: 'normal', opacity: 1, color: tone, position: 'outside', size: 4, replaces: true };
    case 'colorOverlay':
      return { kind, blend: 'normal', opacity: 1, color: tone };
  }
}

/** `color` moved more than halfway to white, or to black when it is light. */
function contrastingTone(color: LayerEffect['color']): LayerEffect['color'] {
  const [red, green, blue] = color;
  const end = 0.3 * red + 0.59 * green + 0.11 * blue > 128 ? 0 : 255;
  const moved = (value: number) => Math.round(value + (end - value) * 0.6);
  return [moved(red), moved(green), moved(blue)];
}

/**
 * `effect`, a stroke, at another `position`, painting there as Photoshop does: every stroke outside and the Normal
 * ones elsewhere replace what they cover.
 */
export function placeStroke(
  effect: Extract<LayerEffect, { kind: 'stroke' }>,
  position: (typeof effect)['position']
): LayerEffect {
  return { ...effect, position, replaces: position === 'outside' || effect.blend === 'normal' };
}

/** The stage of a coat of `effect`; see {@link EffectCoat}. */
export function stageOf(effect: LayerEffect): EffectCoat['stage'] {
  if (effect.kind === 'dropShadow' || effect.kind === 'outerGlow') {
    return 'outside';
  }

  if (effect.kind === 'stroke' && effect.position !== 'inside') {
    return effect.position === 'center' ? 'top' : 'outside';
  }

  return 'inside';
}

const size = z.number().min(0).max(250);
const percent = z.number().min(0).max(100);
const byte = z.number().int().min(0).max(255);
const contour = z
  .array(z.tuple([byte, z.number().finite(), z.boolean()]))
  .min(2)
  .max(16)
  .refine((points) => points.every(([input], index) => index === 0 || input > points[index - 1]![0]), {
    message: 'The points of a contour run left to right.'
  })
  .optional();
const common = {
  blend: z.enum(blendModes),
  opacity: z.number().min(0).max(1),
  color: z.tuple([byte, byte, byte]),
  hidden: z.literal(true).optional()
};
const light = { angle: z.number().finite(), distance: z.number().min(0).max(30000), size };
const curve = { contour, smoothContour: z.boolean() };
const shadow = {
  ...common,
  ...light,
  ...curve,
  globalLight: z.boolean(),
  spread: percent,
  noise: percent,
  knockedOut: z.boolean()
};
const glow = {
  ...common,
  ...curve,
  precise: z.boolean(),
  spread: percent,
  size,
  range: percent,
  noise: percent,
  fromCenter: z.boolean()
};

/** Validates {@link LayerEffect} from files and commands. */
export const layerEffectSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('colorOverlay'), ...common }),
  z.strictObject({
    kind: z.literal('stroke'),
    ...common,
    position: z.enum(['outside', 'inside', 'center']),
    size,
    replaces: z.boolean()
  }),
  z.strictObject({ kind: z.literal('dropShadow'), ...shadow }),
  z.strictObject({ kind: z.literal('innerShadow'), ...shadow }),
  z.strictObject({ kind: z.literal('outerGlow'), ...glow }),
  z.strictObject({ kind: z.literal('innerGlow'), ...glow }),
  z.strictObject({ kind: z.literal('satin'), ...common, ...light, ...curve, invert: z.boolean() })
]) satisfies z.ZodType<LayerEffect>;

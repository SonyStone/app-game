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

/** The coats of `effects`, bottom first, each with its coverage of the same index. */
export function effectCoats(effects: readonly LayerEffect[], coverage: readonly LayerMask[]): EffectCoat[] {
  return effects.map((effect, index) => ({
    effect,
    stage: stageOf(effect),
    replaces: effect.kind === 'stroke' && effect.replaces,
    showsThrough: effect.kind === 'dropShadow' && !effect.knockedOut,
    coverage: coverage[index]!
  }));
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
  color: z.tuple([byte, byte, byte])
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

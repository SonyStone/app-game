import { isBlockEraser } from '@app-game/abr-brush/blockEraser';
import { usesPencilCoverage } from '@app-game/abr-brush/pencil';
import { generatePreviewTip } from '@app-game/abr-brush/physical-tip';
import { decodePreviewResources } from '@app-game/abr-brush/resources';
import { previewStrokeSize } from '@app-game/abr-brush/stroke';
import type { AbrBrushSettings } from '@app-game/abr-paint/engine';
import type { BrushResource } from '@app-game/abr-paint/resources';
import { defaultBrush, type Brush } from '../brush';
import type { PreviewConfiguration, PreviewVariant } from './protocol';
import { previewBytesKey } from './resourceCache';

/** Captures the same independent Flow/Opacity and preset routing used by prepareAbrBrush in Paint. */
export function preparePreview(
  configuration: PreviewConfiguration,
  interactive: boolean,
  decode = decodePreviewResources
) {
  if (configuration.kind === 'brush') {
    const brush = { ...defaultBrush(), ...configuration.brush };
    if (!interactive) {
      const cssWidth = configuration.width / configuration.dpr;
      const cssHeight = configuration.height / configuration.dpr;
      const variant = configuration.variant ?? 'stroke';
      brush.size = rubsPaint(brush)
        ? Math.max(1, Math.round(Math.min(brush.size, cssHeight * rubShare)))
        : previewBrushSize(brush, cssHeight, variant, cssWidth);
      if (variant === 'dab' && brush.flow < 1) {
        const layers = Math.min(4, 1 / Math.max(0.1, brush.spacing));
        brush.flow = 1 - (1 - brush.flow) ** layers;
      }
    }

    return { brush, resources: configuration.resources ?? [] };
  }

  const { input } = configuration;
  const values = input.values;
  const auxiliary = decode(configuration.resources ?? {});
  if (auxiliary.warning) {
    throw new Error(auxiliary.warning);
  }

  const tip = configuration.tip ?? generatePreviewTip(values);
  const resource = (image: typeof tip, role: string): BrushResource => ({
    id: `preview:${role}:${image.width}x${image.height}:${previewBytesKey(image.data)}`,
    width: image.width,
    height: image.height,
    format: 'r8unorm',
    pixels: image.data
  });
  const primary = resource(tip, 'tip');
  const pattern = auxiliary.pattern ? resource(auxiliary.pattern, 'pattern') : undefined;
  const dual = auxiliary.dualTip ? resource(auxiliary.dualTip, 'dual') : undefined;
  const filter = values.tool.type === 'ShTl' || values.tool.type === 'BlTl';
  const fullOpacity = isBlockEraser(values.tool) || ['SmTl', 'MixB'].includes(values.tool.type) || filter;
  const brush = {
    ...defaultBrush(),
    color: input.color,
    backgroundColor: input.secondaryColor,
    size: interactive ? values.diameter : previewStrokeSize(input) / input.dpr,
    spacing: values.spacing / 100,
    hardness: values.hardness / 100,
    flow: filter || values.tool.type === 'SmTl' || usesPencilCoverage(values.tool) ? 1 : input.flow,
    opacity: fullOpacity ? 1 : input.opacity,
    mixing: input.colorMixing ?? 'classic',
    engine: {
      id: 'abr',
      settings: {
        values,
        tipId: primary.id,
        patternId: pattern?.id,
        dualId: dual?.id,
        blendMode: values.tool.type === 'ErTl' ? 'Cler' : values.tool.mode,
        secondaryColor: input.secondaryColor ?? '#ffffff',
        seed: 12345
      }
    }
  };
  return { brush, resources: [primary, ...(pattern ? [pattern] : []), ...(dual ? [dual] : [])] };
}

/**
 * Whether `brush` only moves, softens or sharpens the paint that is there, as a smudge, a blur or a mixer brush without
 * paint of its own: a sample rubs it over paint, as such a brush is used, where one stroke of a weak one shows nothing.
 */
export function rubsPaint(brush: Pick<Brush, 'engine'>) {
  const tool = abrTool(brush);
  return !!tool && (['SmTl', 'ShTl', 'BlTl'].includes(tool.type) || (tool.type === 'MixB' && tool.load < 20));
}

/** The Photoshop tool a brush was imported with, or `undefined` for Paint's own brushes. */
export function abrTool(brush: Pick<Brush, 'engine'>) {
  return brush.engine?.id === 'abr' ? (brush.engine.settings as Partial<AbrBrushSettings>).values?.tool : undefined;
}

/** Share of the strip's height a rubbing brush takes. Its scattering may run over the edge: the bars there tell enough. */
const rubShare = 0.55;

/**
 * The size, in whole document pixels, at which a sample preview draws `brush` for `variant`:
 * - `'stroke'` / `'short'`: keeps the brush's own size while it fits, otherwise maps geometrically so larger brushes
 *   still draw larger without overflowing the strip or shrinking scattered tips to dust.
 * - `'dab'`: centers one tip imprint inside the box's shorter side with generous breathing room around soft edges.
 */
export function previewBrushSize(
  brush: Brush,
  height: number,
  variant: PreviewVariant = 'stroke',
  width = height
): number {
  const spread = scatterSpread(brush);
  if (variant === 'dab') {
    const minSide = Math.max(1, Math.min(width, height));
    const room = (minSide * dabFitShare) / (1 + spread);
    const readable = Math.min(brush.size, Math.round(minSide * dabReadableShare));
    const geometric = (0.18 + Math.log2(1 + brush.size) * 0.075) * minSide;
    return Math.max(1, readable, Math.min(Math.round(Math.min(minSide * dabFitShare, geometric)), Math.floor(room)));
  }

  const span = Math.max(1, variant === 'short' ? Math.min(height, width * 0.65) : height);
  const sampleThickness = Math.min(span * fitShare, 1.2 + Math.log2(1 + brush.size) * span * 0.08);
  const room = (span * fitShare) / (1 + spread);
  const readable = Math.min(brush.size, Math.round(span * readableShare));
  return Math.max(
    1,
    readable,
    Math.min(Math.round(Math.min(brush.size, sampleThickness)), Math.floor(room))
  );
}

/** Share of the strip's height a stroke may take (the S-curve swings 12% each way, leaving 76% clear). */
const fitShare = 0.7;
/** Share of a square dab tile's shorter side a single centered imprint may occupy. */
const dabFitShare = 0.74;
/** Floor share below which a scattered brush's tips become unreadable dust. */
const readableShare = 0.12;
const dabReadableShare = 0.24;

/** How far an ABR brush's scattering spreads its tips, as a multiple of its size; 0 for other brushes. */
function scatterSpread(brush: Brush): number {
  if (brush.engine?.id !== 'abr') {
    return 0;
  }

  const values = (brush.engine.settings as Partial<AbrBrushSettings>).values;
  return values?.useScattering ? values.scattering.scatter / 100 : 0;
}

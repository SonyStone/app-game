import { blockEraserTip, blockEraserValues, isBlockEraser } from '@app-game/abr-brush/blockEraser';
import { brushFormSchema } from '@app-game/abr-brush/form';
import { computedSecondaryTip } from '@app-game/abr-brush/computedTip';
import { paintModes } from '@app-game/abr-brush/paintBlend';
import { pencilUsesBackground } from '@app-game/abr-brush/pencil';
import {
  createAbrStrokeSampler,
  dualPreviewInput,
  supportsAirbrush,
  strokeCompositeOpacity,
  type PreviewPoint,
  type PreviewStroke
} from '@app-game/abr-brush/stroke';
import { z } from 'zod/v3';
import type { AbrRasterSettings } from './gpu/abrStamps';
import type { Dab, Sample } from './input';
import type { AbrBrushInput, AbrStrokeContext, AbrStrokeSession } from './contracts';
import { createPaintRoundStroke } from './paintRoundStroke';
import { adaptiveBrushQuality } from './adaptiveQuality';
import type { AbrBrushCommand } from './commands';
import type { BrushResource } from './resources';

/** Creates one ordered ABR gesture using host-owned resources, input processing, and rendering. */
export function createAbrStroke<Layer, Change, Brush extends AbrBrushInput>({ settings, resources, brush, layer, layers, processor, renderer, view, historySource, modifiers, adaptiveQuality, lod, seed }: AbrStrokeContext<Layer, Change, Brush>): AbrStrokeSession<Change> {
  const restoreHistory =
    settings.values.tool.type === 'ErTl' && (settings.values.tool.eraseToHistory || modifiers?.altKey === true);
  if (restoreHistory && !historySource)
    throw new Error('The selected history source does not contain this layer. Choose another source.');
  if (renderer.supportsPaintRound && resolveAbrCoverage(settings, restoreHistory) === 'paint-round-v1') {
    return createPaintRoundStroke({ settings, brush, layer, processor, renderer, adaptiveQuality, lod });
  }

  const block = isBlockEraser(settings.values.tool);
  if (block) {
    settings = {
      ...settings,
      values: blockEraserValues(settings.values, view),
      patternId: undefined,
      dualId: undefined
    };
    brush = { ...brush, size: settings.values.diameter, opacity: 1, flow: 1 };
  }
  const filter = settings.values.tool.type === 'ShTl' || settings.values.tool.type === 'BlTl';
  const samplesCanvas = filter || settings.values.tool.type === 'SmTl' || settings.values.tool.type === 'MixB';
  const tip = block ? blockEraserResource : resources.get(settings.tipId);
  const pattern = settings.patternId ? resources.get(settings.patternId) : undefined;
  const storedDual = settings.dualId ? resources.get(settings.dualId) : undefined;
  const computedDual = storedDual && !settings.values.dualBrush.tipId
    ? computedSecondaryTip(brush.size * settings.values.dualBrush.diameter / Math.max(1, settings.values.diameter), settings.values.dualBrush)
    : undefined;
  const dual = computedDual ? computedDualResource(computedDual) : storedDual;
  const quality = adaptiveBrushQuality(
    adaptiveQuality ?? false,
    settings.values,
    lod,
    settings.blendMode,
    brush.mixing,
    brush.size,
    settings.values.tipKind === 'sampledBrush' ? tip : undefined
  );
  const input = {
    placement: settings.placement,
    seed: settings.seed ?? seed ?? crypto.getRandomValues(new Uint32Array(1))[0]!,
    values: settings.values,
    color: brush.color,
    secondaryColor: brush.backgroundColor ?? settings.secondaryColor,
    flow: filter ? 1 : brush.flow,
    opacity: filter ? 1 : brush.opacity,
    size: brush.size,
    // Approximate coarse masks draw the same traced tip quads as the exact rasterizer.
    sampledTipGeometry: true,
    minimumSpacing: quality?.minimumSpacing,
    tipSpacing: quality?.tipSpacing
  } satisfies Parameters<typeof createAbrStrokeSampler>[0];
  const sampler = createAbrStrokeSampler(input, tip);
  let pencilContact = settings.values.tool.type === 'PcTl' && settings.values.tool.autoErase;
  const dualInput = dualPreviewInput({ ...input, width: 1, height: 1, dpr: 1, background: '#ffffff' });
  const secondary = dual
    ? createAbrStrokeSampler(
        { ...dualInput, seed: input.seed ^ 0x273ab, size: brush.size * (dualInput.tipScale ?? 1) },
        dual
      )
    : undefined;
  const sample = (samples: readonly Sample[], preview = false) => {
    const points = samples.map(tabletPoint);
    const mode = preview ? 'preview' : 'add';
    return [...(secondary ? dabs(secondary[mode](points), true) : []), ...dabs(sampler[mode](points), false)];
  };
  const rasterSettings: AbrRasterSettings<Layer> = {
    values: settings.values,
    tip,
    pattern,
    dual,
    size: brush.size,
    compositeOpacity: strokeCompositeOpacity(input),
    tipLodBias: quality?.lod,
    mixing: brush.mixing,
    blendMode: settings.blendMode,
    historySource: restoreHistory ? historySource : undefined,
    filter: filter
      ? {
          sharpen: settings.values.tool.type === 'ShTl',
          protectDetail: settings.values.tool.protectDetail,
          strength: settings.values.tool.strength / 100,
          allLayers: settings.values.tool.sharpenAllLayers,
          layers: settings.values.tool.sharpenAllLayers ? (layers ?? [layer]) : [layer]
        }
      : undefined,
    mixer:
      settings.values.tool.type === 'MixB'
        ? {
            key: settings.tipId,
            pickupScale: quality?.pickupScale,
            wet: settings.values.tool.wetness / 100,
            load: settings.values.tool.load / 100,
            mix: settings.values.tool.mix / 100,
            autoFill: settings.values.tool.autoFill,
            autoClean: settings.values.tool.autoClean,
            allLayers: settings.values.tool.sampleAllLayers,
            layers: settings.values.tool.sampleAllLayers ? (layers ?? [layer]) : [layer]
          }
        : undefined,
    smudge:
      settings.values.tool.type === 'SmTl'
        ? {
            strength: settings.values.tool.strength / 100,
            fingerPainting: settings.values.tool.fingerPainting,
            pickupScale: quality?.pickupScale,
            allLayers: settings.values.tool.smudgeAllLayers,
            layers: settings.values.tool.smudgeAllLayers ? (layers ?? [layer]) : [layer]
          }
        : undefined
  };
  if (settings.coverage !== undefined) {
    rasterSettings.coverage = 'photoshop-v1';
  }
  renderer.begin(layer, brush, undefined, rasterSettings);

  const buildUp = settings.values.useBuildUp && supportsAirbrush(settings.values.tool);
  const pulled =
    brush.stroke.mode !== 'none' &&
    settings.values.useSmoothing &&
    settings.values.smoothing.amount > 0 &&
    settings.values.smoothing.pulledString;
  let lastPainted: Sample | undefined;
  let latestInput: Sample | undefined;
  let slack = false;
  const paint = async (samples: readonly Sample[]) => {
    // The idle clock may have advanced beyond a delayed pointer packet. Never rewind the stamp timer.
    const points = samples.map((point) => {
      const next = { ...point, time: Math.max(point.time, lastPainted?.time ?? point.time) };
      lastPainted = next;
      return next;
    });
    // Preserve secondary-tip/canvas interleaving regardless of worker input batching.
    if (samplesCanvas && secondary) {
      for (const point of points) {
        await renderer.paint(sample([point]));
      }
    } else {
      await renderer.paint(sample(points));
    }
  };
  return {
    idle:
      processor.idle || buildUp
        ? async (elapsedMs) => {
            if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return false;
            const points = processor.idle?.(elapsedMs) ?? [];
            if (!points.length) {
              if (!buildUp || !lastPainted || !latestInput || slack) return false;
              points.push({ ...latestInput, x: lastPainted.x, y: lastPainted.y, time: lastPainted.time + elapsedMs });
            }
            // Points have already passed through the processor; applying it again would add latency.
            await paint(points);
            return true;
          }
        : undefined,
    async add(samples) {
      if (pencilContact && samples.length) {
        const pixel = await renderer.readCommittedPixel(layer, samples[0]!);
        if (pencilUsesBackground(pixel, input.color)) {
          sampler.setColors(input.secondaryColor, input.color);
        }
        pencilContact = false;
      }
      for (const point of samples)
        if ([point.x, point.y, point.pressure, point.time].every(Number.isFinite)) latestInput = point;
      const points = processor.add(samples);
      if (samples.length) slack = pulled && !points.length;
      await paint(points);
    },
    preview(enabled) {
      renderer.preview(enabled && !samplesCanvas && !restoreHistory ? sample(processor.preview(), true) : []);
    },
    async finish() {
      await paint(processor.finish());
      return renderer.finish();
    },
    cancel() {
      renderer.cancel();
    }
  };
}

/** Executes a validated idle Mixer command without starting a stroke or modifying document history. */
export function runAbrBrushCommand<Layer, Change, Brush extends AbrBrushInput>({ settings, command, brush, renderer, resources, layer, layers }: Omit<AbrStrokeContext<Layer, Change, Brush>, 'processor'> & { command: AbrBrushCommand }) {
  if (settings.values.tool.type !== 'MixB') throw new Error('Load and Clean require a Mixer Brush preset.');
  resources.get(settings.tipId);
  const wells = {
    load: settings.values.tool.load / 100,
    autoFill: settings.values.tool.autoFill,
    autoClean: settings.values.tool.autoClean
  };
  if (typeof command === 'string') renderer.mixerCommand(command, settings.tipId, brush.color, wells);
  else
    return renderer.loadMixerFromCanvas({
      ...wells,
      key: settings.tipId,
      color: brush.color,
      point: command.point,
      size: brush.size,
      solid: settings.values.tool.loadSolidColorOnly,
      allLayers: settings.values.tool.sampleAllLayers,
      layers: settings.values.tool.sampleAllLayers ? (layers ?? [layer]) : [layer]
    });
}

/** Cloneable preset configuration. Decode before beginning GPU stroke state. */
export const abrBrushSettings = z
  .object({
    /** Defaults to PSD/ABR spacing. Paint distance integrates intervals in pressure-scaled diameters. */
    placement: z.enum(['photoshop-v1', 'paint-distance-v1']).optional(),
    /** Defaults to PSD/ABR coverage. Analytic round requires Paint distance and a compatible host and preset. */
    coverage: z.enum(['photoshop-v1', 'paint-round-v1']).optional(),
    tipId: z.string().min(1).max(512),
    patternId: z.string().min(1).max(512).optional(),
    dualId: z.string().min(1).max(512).optional(),
    values: brushFormSchema,
    /** Optional deterministic replay seed; normal gestures get a fresh random seed. */
    seed: z.number().int().min(0).max(4294967295).optional(),
    blendMode: z.enum(paintModes).default('Nrml'),
    secondaryColor: z
      .string()
      .regex(/^#[\da-f]{6}$/i)
      .default('#ffffff')
  })
  .strict();

/** Validated settings transported between editor UI and the drawing runtime. */
export type AbrBrushSettings = z.infer<typeof abrBrushSettings>;

/**
 * Resolves the entire stroke before sampling. Unsupported presets keep the format's footprint
 * for both real and predicted stamps. Circular tips are invariant under rotation and reflection.
 */
export function resolveAbrCoverage(settings: AbrBrushSettings, restoreHistory = false) {
  if (settings.coverage !== 'paint-round-v1' || settings.placement !== 'paint-distance-v1') {
    return 'photoshop-v1';
  }

  const v = settings.values;
  const eraser = v.tool.type === 'ErTl' && v.tool.eraserMode === 1 && !v.tool.eraseToHistory;
  if ((v.tool.type !== 'PbTl' && !eraser) || restoreHistory ||
      settings.blendMode !== (eraser ? 'Cler' : 'Nrml') || v.tool.mode !== 'Nrml') {
    return 'photoshop-v1';
  }

  if (v.tipKind !== 'computedBrush' || v.roundness !== 100 || v.useDualBrush || settings.dualId ||
      v.useTexture || v.useScattering || v.useBuildUp || v.useWetEdges || v.useNoise ||
      v.useColorDynamics || v.useBrushPose || v.tool.pressureOverridesOpacity) {
    return 'photoshop-v1';
  }

  const transfer = v.transfer;
  if (v.useTransfer && (transfer.opacityControl || transfer.opacityJitter || transfer.opacityMinimum ||
      transfer.flowJitter || transfer.flowMinimum || ![0, 2].includes(transfer.flowControl))) {
    return 'photoshop-v1';
  }

  const shape = v.shapeDynamics;
  if (v.useShapeDynamics && (shape.roundnessJitter || shape.roundnessControl || shape.brushProjection ||
      shape.sizeJitter || shape.sizeMinimum || ![0, 2].includes(shape.sizeControl))) {
    return 'photoshop-v1';
  }

  return 'paint-round-v1';
}

/** Shared 1×1 Block Eraser coverage. One identity per session lets GPU caches reuse its texture. */
const blockEraserResource: BrushResource = (() => {
  const square = blockEraserTip();
  return Object.freeze({
    id: 'block-eraser-square',
    width: square.width,
    height: square.height,
    format: 'r8unorm' as const,
    pixels: square.data
  });
})();

let lastComputedDual: BrushResource | undefined;

/** Wraps a computed secondary tip as a resource, reusing the previous wrapper while its content key
 * is unchanged so repeated strokes with the same dual settings keep hitting GPU texture caches.
 */
function computedDualResource(tip: ReturnType<typeof computedSecondaryTip>): BrushResource {
  if (lastComputedDual?.id === tip.key) {
    return lastComputedDual;
  }

  lastComputedDual = Object.freeze({
    id: tip.key,
    width: tip.width,
    height: tip.height,
    format: 'r8unorm' as const,
    pixels: tip.data
  });
  return lastComputedDual;
}

function tabletPoint(sample: Sample): PreviewPoint {
  return { ...sample, tiltX: sample.tiltX ?? 0, tiltY: sample.tiltY ?? 0, rotation: sample.rotation ?? 0 };
}
function dabs(stroke: PreviewStroke, secondary: boolean): Dab[] {
  return Array.from({ length: stroke.count }, (_, i) => {
    const offset = i * 16;
    const data = stroke.data.subarray(offset, offset + 16);
    const sampledTip = stroke.sampledTips?.[i];
    return {
      x: data[0]!,
      y: data[1]!,
      radius: sampledTip ? Math.hypot(
        Math.max(data[0]! - sampledTip.bounds.left, sampledTip.bounds.right - data[0]!),
        Math.max(data[1]! - sampledTip.bounds.top, sampledTip.bounds.bottom - data[1]!)) : Math.hypot(data[2]!, data[3]!),
      flow: data[8]!,
      abr: {
        data,
        secondary,
        sampledTip,
        spacingRatio: stroke.spacingRatios?.[i],
        spacingStep: stroke.spacingSteps?.[i],
        mixing: stroke.mixing ? { wet: stroke.mixing[i * 2]!, mix: stroke.mixing[i * 2 + 1]! } : undefined
      }
    };
  });
}

import { brushFormSchema } from '@app-game/abr-brush/form';
import { createAbrSmoothing } from '@app-game/abr-brush/stroke';
import type { Sample } from '../brush';
import { createStudioProcessor, studioProcessors, type StrokeProcessorFactory } from '../strokeProcessors';

/**
 * Stroke processor for Photoshop ABR presets. When the preset's Photoshop smoothing is inactive (`!useSmoothing` or
 * `amount <= 0`), delegates to the brush's selected Paint stroke processor (`studio` midpoint quadratics by default, or
 * `normal`/`smooth` cubic curves) so fast strokes stay curved instead of connecting sparse pointer packets with
 * straight chords. When Photoshop smoothing is active, pipes the leash smoother's output through midpoint quadratic
 * curve fitting while omitting prediction (smoothed strokes trail the pen on purpose).
 */
export const createAbrProcessor: StrokeProcessorFactory = (brush, zoom) => {
  const settings = brush.engine?.settings;
  if (!settings || typeof settings !== 'object' || !('values' in settings)) {
    throw new Error('ABR processor needs a preset.');
  }

  const values = brushFormSchema.parse(settings.values);
  const smoothed = values.useSmoothing && values.smoothing.amount > 0;
  if (!smoothed) {
    const mode = brush.stroke.mode;
    const factory = mode in studioProcessors ? studioProcessors[mode] : createStudioProcessor;
    return factory(brush, zoom);
  }

  const smoother = createAbrSmoothing(values, 1 / Math.max(0.0001, zoom));
  const curve = createStudioProcessor(brush, zoom);
  return {
    canSplitContact: false,
    add(samples) {
      return curve.add(smoother.add(samples.map(withTabletAxes)));
    },
    preview() {
      const smoothedPreview = smoother.preview();
      if (smoothedPreview.length) {
        return [...curve.preview(), ...smoothedPreview];
      }

      return curve.preview();
    },
    // Every catch-up step must produce output. An empty tick stops the runtime's idle clock.
    idle: smoother.idle ? (elapsedMs) => curve.add(smoother.idle!(elapsedMs), 0) : undefined,
    finish() {
      return [...curve.add(smoother.finish()), ...curve.finish()];
    }
  };
};

function withTabletAxes(sample: Sample) {
  return {
    ...sample,
    tiltX: sample.tiltX ?? 0,
    tiltY: sample.tiltY ?? 0,
    rotation: sample.rotation ?? 0
  };
}

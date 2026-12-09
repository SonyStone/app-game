import { z } from 'zod';
import { createStrokeSampler } from '../brush';
import { brushQualityAtLod } from '@app-game/abr-paint/adaptiveQuality';
import { defineBrushEngine } from './defineBrushEngine';

/** Typed preset overrides for the round engine; omitted values preserve the current brush controls. */
export const roundBrush = defineBrushEngine({
  id: 'round',
  parse: (input: unknown) => roundSettings.parse(input),
  create: ({ brush: input, settings, layer, processor, renderer, adaptiveQuality, lod }) => {
    const brush = {
      ...input,
      hardness: settings.hardness ?? input.hardness,
      spacing: settings.spacing ?? input.spacing
    };
    const sampler = createStrokeSampler(brush, brushQualityAtLod(adaptiveQuality ?? false, lod)?.minimumSpacing);
    renderer.begin(layer, brush, 'round', settings);
    return {
      // A processor that keeps moving while the pen holds still, such as the stabilizer, paints from the idle clock.
      ...(processor.idle
        ? {
            async idle(elapsedMs: number) {
              const points = processor.idle!(elapsedMs);
              await renderer.paint(sampler.add(points));
              return points.length > 0;
            }
          }
        : {}),
      async add(samples) {
        await renderer.paint(sampler.add(processor.add(samples)));
      },
      preview(enabled) {
        renderer.preview(enabled ? sampler.preview(processor.preview()) : []);
      },
      async finish() {
        await renderer.paint(sampler.add(processor.finish()));
        return renderer.finish();
      },
      cancel() {
        renderer.cancel();
      }
    };
  }
});

/** Compatible factory for existing application recipes; selection validation is shared with roundBrush.select. */
export const roundBrushEngine = roundBrush.engine;

/** Validates the optional overrides carried by stored round-engine selections. */
export const roundSettings = z
  .object({
    hardness: z.number().finite().min(0).max(1).optional(),
    spacing: z.number().finite().min(0.01).max(1).optional()
  })
  .strict()
  .default({});

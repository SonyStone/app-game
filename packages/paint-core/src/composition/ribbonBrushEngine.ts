import { z } from 'zod';
import type { Sample } from '../brush';
import { defineBrushEngine } from './defineBrushEngine';
import { createRibbonSampler } from './ribbonGeometry';

/** Nib angle in clockwise document-space degrees and minor/major diameter ratio. */
export const ribbonSettings = z
  .object({
    nibAngle: z.number().finite().min(-180).max(180),
    nibAspect: z.number().finite().min(0.02).max(1)
  })
  .strict();

/** Flat calligraphic nib. Paint symmetry is disabled because reflecting the endpoints also requires reflecting the nib. Select with ribbonBrush.select({ nibAngle, nibAspect }). */
export const ribbonBrush = defineBrushEngine({
  id: 'ribbon',
  parse: (input) => ribbonSettings.parse(input),
  create({ brush, layer, settings, processor, renderer }) {
    const sampler = createRibbonSampler(brush, settings);
    renderer.begin(layer, brush, 'ribbon', settings);
    const paint = (points: readonly Sample[]) => renderer.paint(sampler.add(points));
    return {
      add: (samples) => paint(processor.add(samples)),
      preview: (enabled) => renderer.preview(enabled ? sampler.preview(processor.preview()) : []),
      async finish() {
        await paint(processor.finish());
        return renderer.finish();
      },
      cancel: () => renderer.cancel(),
      idle:
        processor.idle &&
        (async (ms) => {
          const points = processor.idle!(ms);
          await paint(points);
          return points.length > 0;
        })
    };
  }
});

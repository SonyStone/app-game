import { abrBrushSettings, createAbrStroke, runAbrBrushCommand } from '@app-game/abr-paint';
import { abrBrushCommand } from '@app-game/abr-paint/commands';
import type { AbrBrushSettings } from '@app-game/abr-paint/engine';
import { brushStrokeRenderer } from './brushStrokeRenderer';
import type { BrushEngine } from './contracts';
import { defineBrushEngine } from './defineBrushEngine';

/** Registers the reusable ABR implementation with Paint's JSX/worker composition. */
export const abrBrush = defineBrushEngine({
  id: 'abr',
  parse: (input: unknown) => abrBrushSettings.parse(input),
  create: beginAbrStroke,
  commands: { parse: (input: unknown) => abrBrushCommand.parse(input), run: (context) => runAbrBrushCommand(context) }
});

/** Translates abr-paint's legacy (layer, brush, undefined, settings) call to an explicit solver ID.
 * Analytic Paint coverage uses the round solver. All other ABR raster settings go to the ABR solver.
 */
export function beginAbrStroke(context: Parameters<BrushEngine>[0] & { settings: AbrBrushSettings }) {
  const { renderer } = context;
  const session = createAbrStroke({
    ...context,
    renderer: {
      ...brushStrokeRenderer(renderer),
      begin(layer, brush, _tip, settings) {
        if (settings.coverage === 'paint-round-v1') {
          renderer.begin(
            layer,
            {
              ...brush,
              hardness: settings.values.hardness / 100,
              opacity: settings.compositeOpacity ?? 1,
              tool: settings.values.tool.type === 'ErTl' ? 'eraser' : 'brush'
            },
            'round'
          );
          return;
        }

        renderer.begin(layer, brush, 'abr', settings);
      }
    }
  });

  // A coalesced first movement can expand into thousands of stamps before the first paint call.
  // Dual tips need the original secondary/primary order. Smoothing may depend on the whole packet.
  const { values } = context.settings;
  if (!context.processor.canSplitContact || values.tool.type !== 'PbTl' || values.useDualBrush || values.tipKind !== 'sampledBrush') {
    return session;
  }

  let contact = true;
  return {
    ...session,
    async add(samples: Parameters<typeof session.add>[0]) {
      if (contact && samples.length) {
        contact = false;
        if (samples.length > 1) {
          await session.add(samples.slice(0, 1));
          samples = samples.slice(1);
        }
      }

      await session.add(samples);
    }
  };
}

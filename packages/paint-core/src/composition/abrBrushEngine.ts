import { abrBrushSettings, createAbrStroke, runAbrBrushCommand } from '@app-game/abr-paint';
import { abrBrushCommand } from '@app-game/abr-paint/commands';
import type { AbrBrushSettings } from '@app-game/abr-paint/engine';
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
  return createAbrStroke({
    ...context,
    renderer: {
      supportsPaintRound: renderer.supportsPaintRound,
      paint: renderer.paint,
      preview: renderer.preview,
      finish: renderer.finish,
      cancel: renderer.cancel,
      readCommittedPixel: renderer.readCommittedPixel,
      mixerCommand: renderer.mixerCommand,
      loadMixerFromCanvas: renderer.loadMixerFromCanvas,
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
}

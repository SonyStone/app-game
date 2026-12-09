import { curvePosition, curveValue } from '@app-game/abr-brush/sliderCurves';
import { dispatchPropertyWrite } from '../../../features/operators';
import { brushSettingDefinitions, type PropertyHandle } from '../../../features/properties';
import type { LegoServices } from '../LegoServices';
import { unitSuffix } from './ValueEntry';
import type { ValueChannel } from './values';

/**
 * The kind of the value part for the brush setting `id`: Size and Opacity reuse the board's own parts, every other
 * number setting has the part its channel below defines.
 */
export function brushSettingKind(id: string) {
  return id === 'size' || id === 'opacity' ? `value:${id}` : `value:brush:${id}`;
}

/**
 * A part for every number setting of the brush studio, generated once from the `brush.setting[<id>]` properties (Size
 * and Opacity are the board's own parts, `brush.size` and `brush.opacity`). Availability, bounds, step, slider curve
 * and value come from the session's property handle, and an edit is its `brush.setSetting` command, so a part on the
 * board, its row in the studio and an MCP write always agree. Only the row's named levels and its number format come
 * from the studio row itself. An unavailable part reads 0 over 0 to 1 and takes no edits.
 */
export const brushChannels: readonly ValueChannel[] = brushSettingDefinitions.flatMap(
  ({ setting, ui }): ValueChannel[] => {
    if (setting.kind !== 'number') {
      return [];
    }

    const handle = (s: LegoServices) => s.properties.brushSetting(setting.id) as PropertyHandle<number>;
    const active = (s: LegoServices) => handle(s).available();
    const hints = (s: LegoServices) => handle(s).ui();
    const label = ui!.label!;
    return [
      {
        id: `brush:${setting.id}`,
        group: 'brush-values',
        label,
        short: label,
        unit: setting.unit,
        colored: false,
        studioOnly: true,
        min: 0,
        minimum: (s) => hints(s)?.min ?? 0,
        max: (s) => hints(s)?.max ?? 1,
        step: setting.step,
        levels: setting.levels,
        active,
        read: (s) => (active(s) ? handle(s).read() : 0),
        write: (s, value) => (active(s) ? dispatchPropertyWrite(s.operators, handle(s), value, 'part') : undefined),
        toFraction: (value, max, s) => {
          const points = hints(s)?.points;
          const min = hints(s)?.min ?? 0;
          return points ? curvePosition(points, value) : (value - min) / (max - min || 1);
        },
        fromFraction: (fraction, max, s) => {
          const points = hints(s)?.points;
          const min = hints(s)?.min ?? 0;
          return points ? curveValue(points, fraction) : min + fraction * (max - min);
        },
        format: (value) => `${setting.format?.(value) ?? Number(value.toFixed(3))}${unitSuffix(setting.unit)}`
      }
    ];
  }
);

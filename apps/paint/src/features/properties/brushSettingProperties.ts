import { z } from 'zod';
import { brushSettingName } from '../brush-editor';
import { propertyOperations } from './propertyOperations';
import {
  brushSettingAvailable, brushSettingUnchanged, propertyBrushSettings, type BrushSettingValue, type BrushSettingView
} from './brushSettingRules';
import type { PaintPropertyOwners, paintPropertyScope } from './scalarProperties';
import type { PropertyDefinition } from './defineProperty';

/** The studio settings with property bindings. Each write goes through the session's one brush settings editor. */
export const brushSettingDefinitions = propertyBrushSettings.map(defineBrushSetting);

/** The property definition for a registered brush setting ID. */
export function brushSettingDefinition(id: string) {
  return byId.get(id);
}

function defineBrushSetting(row: (typeof propertyBrushSettings)[number]) {
  const { category, setting, schema } = row;
  const number = setting.kind === 'number' ? setting : undefined;
  const bound = <T>(s: PaintPropertyOwners, measure: (current: BrushSettingView) => T, fallback: T) => {
    const current = s.brushSettings.view();
    return brushSettingAvailable(row, current) ? measure(current) : fallback;
  };

  return {
    address: { kind: 'brush-setting', settingId: setting.id },
    schema,
    category,
    setting,
    read: (s) => {
      const current = s.brushSettings.view();
      return current ? setting.read(current) : neutral(setting);
    },
    available: (s) => brushSettingAvailable(row, s.brushSettings.view()),
    write: {
      operation: propertyOperations.brushSetting,
      params: (_target, value) => ({ id: setting.id, value }),
      isNoop: (value, _current, s) => {
        const current = s.brushSettings.latest();
        return !current || brushSettingUnchanged(setting, current, value);
      },
      // A write may follow the one that switched its group on in the same turn.
      available: (s) => brushSettingAvailable(row, s.brushSettings.latest())
    },
    persistence: 'brush-tools',
    undo: 'none',
    commit: 'live',
    ui: {
      label: brushSettingName(category, setting),
      ...(number && {
        unit: number.unit,
        step: number.step,
        min: (s: PaintPropertyOwners) => bound(s, number.min, 0),
        max: (s: PaintPropertyOwners) => bound(s, number.max, 1),
        levels: number.levels,
        saved: (s: PaintPropertyOwners) => {
          const saved = s.brushSettings.saved?.();
          return brushSettingAvailable(row, saved) ? number.read(saved) : undefined;
        },
        ...(number.curve && {
          points: (s: PaintPropertyOwners) => bound(s, (current) => number.curve?.(current), undefined)
        })
      }),
      ...(setting.kind === 'choice' && { options: setting.options })
    },
    formatDisplay: number?.format
  } satisfies PropertyDefinition<
    { kind: 'brush-setting'; settingId: string }, typeof paintPropertyScope, z.ZodType<BrushSettingValue>,
    PaintPropertyOwners, typeof propertyOperations.brushSetting
  > & Pick<typeof row, 'category' | 'setting'>;
}

/** What a setting reads while there is no brush document to edit. */
function neutral(setting: (typeof propertyBrushSettings)[number]['setting']) {
  switch (setting.kind) {
    case 'number':
      return 0;
    case 'toggle':
      return false;
    case 'choice':
      return setting.options[0]?.value ?? '';
  }
}

const byId = new Map(brushSettingDefinitions.map((definition) => [definition.setting.id, definition]));

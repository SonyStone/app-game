import type { BrushSetting } from '../../../features/brush-editor';
import { brushSettingDefinitions, path } from '../../../features/properties';
import type { NumericPartProjection } from './values';

/**
 * The kind of the value part for the brush setting `id`: Size and Opacity reuse the board's own parts, every other
 * number setting has the part its projection below defines.
 */
export function brushSettingKind(id: string) {
  return id === 'size' || id === 'opacity' ? `value:${id}` : `value:brush:${id}`;
}

/** The typed property path for brush studio setting `setting`. */
export function brushSettingPath(setting: BrushSetting) {
  if (setting.id === 'size') {
    return path.brush.size;
  }

  if (setting.id === 'opacity') {
    return path.brush.opacity;
  }

  return path.brush.setting(setting);
}

/**
 * Data projections for every number setting of the brush studio, generated once from the `brush.setting[<id>]`
 * properties (Size and Opacity reuse `path.brush.size` and `path.brush.opacity`).
 */
export const brushValueProjections: readonly NumericPartProjection[] = brushSettingDefinitions.flatMap(
  ({ setting, ui }): NumericPartProjection[] =>
    setting.kind === 'number'
      ? [
          {
            id: `brush:${setting.id}`,
            path: path.brush.setting(setting),
            widget: 'value',
            look: 'slider',
            group: 'brush-values',
            label: ui!.label!,
            short: ui!.label!,
            studioOnly: true
          }
        ]
      : []
);

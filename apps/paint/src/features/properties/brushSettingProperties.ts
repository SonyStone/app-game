import { brushCategories, brushSettingName, type BrushCategory, type BrushSetting } from '../brush-editor';
import type { BrushEdit } from '../brush';
import { z } from 'zod';
import type { PaintPropertyOwners, paintPropertyScope } from './createPaintProperties';
import type { PropertyDefinition } from './defineProperty';

/**
 * The brush studio's settings as properties, `brush.setting[<id>]`, one per row of its registry (`brushCategories`)
 * but Size and Opacity, which are `brush.size` and `brush.opacity`. Each reads and edits the current brush's document
 * through the session's one brush settings editor (`createBrushSettingsEditor`): a write is `brush.setSetting`, which
 * patches the document with every edit made so far (the editor's `latest`, so writes in one turn all land) and resolves
 * it asynchronously, ABR images included, so the value echoes at once and the brush follows once the edit settles. A
 * number is rounded to its step and clamped to its current bounds, as in the studio. A setting is available while its
 * category and row apply to the brush and are enabled.
 */
export const brushSettingDefinitions: readonly BrushSettingDefinition[] = brushCategories.flatMap((category) =>
  category.settings
    .filter((setting) => setting.id !== 'size' && setting.id !== 'opacity')
    .map((setting) => defineBrushSetting(category, setting))
);

/** A brush setting's property, with the studio row it projects for controls that need its curve or levels. */
export type BrushSettingDefinition = PropertyDefinition<
  `brush.setting[${string}]`,
  typeof paintPropertyScope,
  z.ZodType<number | boolean | string>,
  PaintPropertyOwners,
  { id: string; value: number | boolean | string }
> & {
  readonly category: BrushCategory;
  readonly setting: BrushSetting;
  readonly write: {
    readonly apply: (owners: PaintPropertyOwners, value: number | boolean | string) => Promise<BrushEdit> | undefined;
  };
};

/** The brush's document as the studio reads it, which every setting reads and writes. */
type BrushView = Parameters<BrushSetting['read']>[0];

/** The brush settings editor the properties read and edit; see `createBrushSettingsEditor`. */
export type BrushSettingsOwner = {
  /** The current brush's document as the studio reads it; `undefined` for a brush that has none to edit. */
  view: () => BrushView | undefined;
  /** The document with every edit made so far, this turn's included; reactive like `view`. */
  latest: () => BrushView | undefined;
  /** Edits the document to `next`; see `BrushEdit`. */
  edit: (next: string) => Promise<BrushEdit>;
};

/** The setting definition with key `brush.setting[<id>]`, by setting ID. */
export function brushSettingDefinition(id: string) {
  return byId.get(id);
}

/** The property key of brush setting `id`. */
export function brushSettingKey(id: string) {
  return `brush.setting[${id}]` as const;
}

/** The operator input of a brush setting write: a setting ID of the family and a value its own schema accepts. */
export const brushSettingParams = z
  .object({
    id: z.string().min(1),
    value: z.union([z.number(), z.boolean(), z.string()])
  })
  .superRefine(({ id, value }, context) => {
    const definition = byId.get(id);
    if (!definition) {
      context.addIssue({ code: 'custom', path: ['id'], message: `Unknown brush setting "${id}".` });
      return;
    }

    const parsed = definition.schema.safeParse(value);
    if (!parsed.success) {
      context.addIssue({ code: 'custom', path: ['value'], message: parsed.error.issues[0]?.message ?? 'Invalid value.' });
    }
  });

function defineBrushSetting(category: BrushCategory, setting: BrushSetting): BrushSettingDefinition {
  const view = (s: PaintPropertyOwners) => s.brushSettings.view();
  // Judged on the latest document, so a write may follow the one that switched its group on in the same turn.
  const active = (s: PaintPropertyOwners) => {
    const current = s.brushSettings.latest();
    return !!current && category.applies(current) && setting.applies(current) && setting.enabled(current);
  };
  const number = setting.kind === 'number' ? setting : undefined;
  // Patches the latest document once; a value that patches nothing, such as one that rounds to the current one, sends
  // no edit.
  const apply = (s: PaintPropertyOwners, value: number | boolean | string) => {
    const current = s.brushSettings.latest();
    const next = current && write(current, value);
    return next === undefined || next === current?.text ? undefined : s.brushSettings.edit(next);
  };

  return {
    key: brushSettingKey(setting.id),
    scope: 'session',
    schema: schemaOf(setting),
    category,
    setting,
    read: (s) => {
      const current = view(s);
      return current ? setting.read(current) : neutral(setting);
    },
    available: active,
    write: {
      operator: 'brush.setSetting',
      params: (value) => ({ id: setting.id, value }),
      // Compares the one setting, not a patched document: a drag asks this on every move.
      isNoop: (value, _current, s) => {
        const current = s.brushSettings.latest();
        return !current || setting.read(current) === value;
      },
      apply
    },
    persistence: 'brush-tools',
    undo: 'none',
    commit: 'live',
    ui: {
      label: brushSettingName(category, setting),
      ...(number && {
        unit: number.unit,
        step: number.step,
        min: (s: PaintPropertyOwners) => (active(s) ? number.min(view(s)!) : 0),
        max: (s: PaintPropertyOwners) => (active(s) ? number.max(view(s)!) : 1),
        ...(number.curve && {
          points: (s: PaintPropertyOwners) => (active(s) ? number.curve?.(view(s)!) : undefined)
        })
      })
    }
  };

  /** The document's next text with `value`, which the schema has accepted for this setting's kind. */
  function write(current: BrushView, value: number | boolean | string) {
    switch (setting.kind) {
      case 'number':
        return setting.write(current, value as number);
      case 'toggle':
        return setting.write(current, value as boolean);
      case 'choice':
        return setting.write(current, value as string);
    }
  }
}

function schemaOf(setting: BrushSetting): z.ZodType<number | boolean | string> {
  switch (setting.kind) {
    case 'number':
      return z.number();
    case 'toggle':
      return z.boolean();
    case 'choice':
      return z.enum(setting.options.map((option) => option.value) as [string, ...string[]]);
  }
}

/** What a setting reads while the brush has no document to edit. */
function neutral(setting: BrushSetting) {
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

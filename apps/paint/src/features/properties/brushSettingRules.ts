import { z } from 'zod';
import type { BrushEdit } from '../brush';
import { brushCategories, type BrushCategory, type BrushSetting } from '../brush-editor';

/** The brush's document as the studio reads it, which every setting reads and writes. */
export type BrushSettingView = Parameters<BrushSetting['read']>[0];

/** The brush settings editor the properties read and edit; see `createBrushSettingsEditor`. */
export type BrushSettingsOwner = {
  /** The current brush's document as the studio reads it; `undefined` for a brush that has none to edit. */
  view: () => BrushSettingView | undefined;
  /** The document with every edit made so far, this turn's included; reactive like `view`. */
  latest: () => BrushSettingView | undefined;
  /** The document as the brush's preset has it saved, without the changes made since. */
  saved?: () => BrushSettingView | undefined;
  /** Edits the document to `next`; see `BrushEdit`. */
  edit: (next: string) => Promise<BrushEdit>;
};

/** The published setting rows. Size and Opacity have scalar properties of their own. */
export const propertyBrushSettings = brushCategories.flatMap((category) =>
  category.settings
    .filter(({ id }) => id !== 'size' && id !== 'opacity')
    .map((setting) => ({ category, setting, schema: schemaOf(setting) }))
);

/** Looks up the studio row and validator shared by the property and operator. */
export function propertyBrushSetting(id: string) {
  return byId.get(id);
}

/** An ID of the property family and a value accepted by that specific row. */
export const brushSettingParams = z
  .object({ id: z.string().min(1), value: z.union([z.number(), z.boolean(), z.string()]) })
  .superRefine(({ id, value }, context) => {
    const row = byId.get(id);
    if (!row) {
      context.addIssue({ code: 'custom', path: ['id'], message: `Unknown brush setting "${id}".` });
      return;
    }

    const parsed = row.schema.safeParse(value);
    if (!parsed.success) {
      context.addIssue({ code: 'custom', path: ['value'], message: parsed.error.issues[0]?.message ?? 'Invalid value.' });
    }
  });

/** Whether the row can be edited in this view of the brush, including its category and group switches. */
export function brushSettingAvailable(
  { category, setting }: { category: BrushCategory; setting: BrushSetting },
  view: BrushSettingView | undefined
): view is BrushSettingView {
  return !!view && category.applies(view) && setting.applies(view) && setting.enabled(view);
}

/** Compares a UI input in the units in which the studio rounds, clamps and reads the setting. */
export function brushSettingUnchanged(setting: BrushSetting, view: BrushSettingView, value: BrushSettingValue): boolean {
  const current = setting.read(view);
  if (setting.kind === 'number' && typeof current === 'number' && typeof value === 'number' && !Number.isNaN(value)) {
    const stepped = Math.round(value / setting.step) * setting.step;
    const normalized = Math.max(setting.min(view), Math.min(setting.max(view), stepped));
    return Math.abs(current - normalized) <= setting.step * 1e-9;
  }

  return current === value;
}

/** Patches the current document using the studio's conversion and normalization for this row. */
export function patchBrushSetting(setting: BrushSetting, view: BrushSettingView, value: BrushSettingValue): string {
  switch (setting.kind) {
    case 'number':
      return setting.write(view, value as number);
    case 'toggle':
      return setting.write(view, value as boolean);
    case 'choice':
      return setting.write(view, value as string);
  }
}

/** The value accepted by a property-backed brush setting, in the studio row's units. */
export type BrushSettingValue = ReturnType<BrushSetting['read']>;

/** A value validated against a studio choice row whose options are generated at runtime. */
export type BrushSettingOption = z.output<ReturnType<typeof choiceSchema>>;

function schemaOf(setting: BrushSetting): z.ZodType<BrushSettingValue> {
  switch (setting.kind) {
    case 'number':
      return z.number();
    case 'toggle':
      return z.boolean();
    case 'choice':
      return choiceSchema(setting);
  }
}

function choiceSchema(setting: Extract<BrushSetting, { kind: 'choice' }>) {
  return z.enum(setting.options.map((option) => option.value)).brand<'BrushSettingOption'>();
}

const byId = new Map(propertyBrushSettings.map((row) => [row.setting.id, row]));

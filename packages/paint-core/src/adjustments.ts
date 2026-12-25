import { psdSettingsTable, type PsdAdjustmentSettings } from '@app-game/psd';
import { z } from 'zod';
import type { ColorTable } from './colorTable';

/**
 * The settings of an adjustment layer that Paint edits, Curves or Hue/Saturation, as Photoshop has them. The codec
 * makes the layer's `ColorTable` of them, so that the canvas shows what Photoshop would.
 */
export type AdjustmentSettings = PsdAdjustmentSettings;

export type AdjustmentKind = AdjustmentSettings['kind'];

type Range = Extract<AdjustmentSettings, { kind: 'hueSaturation' }>['ranges'][number];

/** A new adjustment of `kind`, which changes nothing yet. */
export function newAdjustmentSettings(kind: AdjustmentKind): AdjustmentSettings {
  if (kind === 'curves') {
    return { kind, curves: [straightCurve(), straightCurve(), straightCurve(), straightCurve()] };
  }

  return {
    kind,
    colorize: false,
    colorized: [0, 25, 0],
    master: [0, 0, 0],
    // Reds, yellows, greens, cyans, blues and magentas: 30° wide, fading over 30° either side.
    ranges: [0, 60, 120, 180, 240, 300].map(
      (hue): Range => ({
        angles: [(hue + 315) % 360, (hue + 345) % 360, hue + 15, hue + 45],
        shift: [0, 0, 0]
      })
    )
  };
}

/** The curve that changes nothing. */
export function straightCurve(): [number, number][] {
  return [
    [0, 0],
    [255, 255]
  ];
}

/** What an adjustment of `kind` is called, as in Photoshop. */
export const adjustmentNames: Record<AdjustmentKind, string> = {
  curves: 'Curves',
  hueSaturation: 'Hue/Saturation'
};

/** A curve holds at most this many points, as Photoshop's do. */
export const maxCurvePoints = 14;

/**
 * The colors of an adjustment with `settings`. Loads the codec on first use; the latest table is kept, so committing
 * what was just previewed is immediate. Throws for settings the schema would refuse.
 */
export async function adjustmentTable(settings: AdjustmentSettings): Promise<ColorTable> {
  const key = JSON.stringify(settings);
  if (latest?.key !== key) {
    const table = await psdSettingsTable(settings);
    if (!table) {
      throw new Error('This adjustment cannot be shown.');
    }

    const cube = table.separable ? {} : { cube: { side: table.side, colors: table.cube } };
    latest = { key, table: { ramp: table.ramp, ...cube } };
  }

  return latest.table;
}

let latest: { key: string; table: ColorTable } | undefined;

const byte = z.number().int().min(0).max(255);
const curveSchema = z
  .array(z.tuple([byte, byte]))
  .min(2)
  .max(19)
  .refine((points) => points.every(([input], index) => index === 0 || input > points[index - 1]![0]), {
    message: 'The points of a curve run left to right.'
  });
const percent = z.number().int().min(-100).max(100);
const angle = z.number().int().min(0).max(360);
const shiftSchema = z.tuple([z.number().int().min(-180).max(180), percent, percent]);

/** Validates {@link AdjustmentSettings} from files and commands. */
export const adjustmentSettingsSchema: z.ZodType<AdjustmentSettings, AdjustmentSettings> = z.discriminatedUnion(
  'kind',
  [
    z.strictObject({
      kind: z.literal('curves'),
      curves: z.tuple([curveSchema, curveSchema, curveSchema, curveSchema])
    }),
    z.strictObject({
      kind: z.literal('hueSaturation'),
      colorize: z.boolean(),
      colorized: z.tuple([angle, z.number().int().min(0).max(100), percent]),
      master: shiftSchema,
      ranges: z.array(z.strictObject({ angles: z.tuple([angle, angle, angle, angle]), shift: shiftSchema })).length(6)
    })
  ]
);

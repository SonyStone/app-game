import { z } from 'zod';
import { TILE_SIZE } from '../brush';
import type { RuntimeInitialState } from '../runtime/middleware';

const point = z.object({ x: z.number(), y: z.number() });
const tileKey = z.string().regex(/^-?\d+,-?\d+$/);
const bytes = z.instanceof(Uint8Array);
const selection = z.object({
  outside: z.literal([0, 255]),
  tiles: z.map(tileKey, bytes.refine(({ byteLength }) => byteLength === TILE_SIZE * TILE_SIZE))
});
const preview = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('hidden') }),
  z.object({ kind: z.literal('offset'), offset: point }),
  z.object({ kind: z.literal('shape'), points: z.array(point), mode: z.enum(['replace', 'add', 'subtract', 'intersect']) })
]);
const resource = z.object({
  id: z.string().max(512).refine((id) => id.trim().length > 0),
  width: z.number().int().min(1).max(16384), height: z.number().int().min(1).max(16384),
  format: z.literal('r8unorm'), pixels: bytes
}).refine(({ width, height, pixels }) => pixels.byteLength === width * height);

const controls = z.object({
  viewport: z.object({
    pixelView: z.object({ smooth: z.boolean(), grid: z.boolean() }),
    maskOverlay: z.boolean(), maskPaint: z.enum(['reveal', 'hide'])
  }),
  selection: z.object({
    selection, clipboard: z.object({ mask: selection, tiles: z.map(tileKey, bytes) }).optional(),
    selectionPreview: preview.optional(), selectionAnimate: z.boolean()
  }),
  stroke: z.object({ liveTail: z.boolean(), adaptiveQuality: z.boolean(), resources: z.array(resource) })
}).optional() satisfies z.ZodType<RuntimeInitialState['controls']>;

/** Validates decoded baseline controls and picks the fields that capture writes. */
export function parseIntentControls(value: unknown): RuntimeInitialState['controls'] {
  return controls.parse(value);
}

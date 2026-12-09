import type { Brush } from '@app-game/paint-core/brush';
import type { StrokeSettings } from '@app-game/paint-core/strokeSettings';
import { createSignal } from 'solid-js';

/**
 * Paint's own brush settings as separate fields, the stroke's member by member: what the board and the brush studio
 * both write, and what `createBrushFieldWrites` numbers. The engine, the tool and the colors are not among them: the
 * engine is the brush document's, which only the studio edits, and the colors are the user's.
 */
export const brushFieldPaths = [
  'size',
  'opacity',
  'flow',
  'hardness',
  'spacing',
  'pressureSize',
  'pressureFlow',
  'mixing',
  'stroke.mode',
  'stroke.normal',
  'stroke.smooth',
  'stroke.stabilizer',
  'stroke.catchUp'
] as const;

/** One of {@link brushFieldPaths}. */
export type BrushFieldPath = (typeof brushFieldPaths)[number];

/** The value of the field `path` in `settings`; `undefined` where `settings` leave it out. */
export function brushField(settings: Partial<Brush>, path: BrushFieldPath): unknown {
  return path.startsWith('stroke.')
    ? settings.stroke?.[path.slice(7) as keyof StrokeSettings]
    : settings[path as Exclude<BrushFieldPath, `stroke.${string}`>];
}

/**
 * Writes `value` into the field `path` of `patch`, a patch of the brush `brush`: a stroke member goes into the patch's
 * stroke, which starts as `brush`'s, since a brush takes its stroke whole.
 */
export function putBrushField(patch: Partial<Brush>, brush: Brush, path: BrushFieldPath, value: unknown) {
  if (path.startsWith('stroke.')) {
    patch.stroke = { ...(patch.stroke ?? brush.stroke), [path.slice(7)]: value };
  } else {
    Object.assign(patch, { [path]: value });
  }
}

/** The fields whose values differ between `before` and `after`. */
export function changedBrushFields(before: Brush, after: Brush): BrushFieldPath[] {
  return brushFieldPaths.filter((path) => brushField(before, path) !== brushField(after, path));
}

/**
 * The write ledger of brush fields: every write, by the board, the studio or anything else, takes the next number of
 * one increasing sequence, recorded per preset for each field it changes. The latest writer of a field is the one whose
 * number `last` still gives; an edit published later than it was written keeps only the fields it is still the latest
 * writer of. `last` and `latest` are not reactive; `version` is.
 */
export function createBrushFieldWrites() {
  let sequence = 0;
  const presets = new Map<string, { latest: number; fields: Map<BrushFieldPath, number> }>();
  const [version, setVersion] = createSignal(0, { ownedWrite: true });

  return {
    /**
     * Changes with every write recorded and every preset forgotten, for readers that decide by `last` or `latest`: a
     * write that keeps the brush's values notifies nobody through the brush. Reactive.
     */
    version,
    /** The number of the latest write of the field `path` of preset `id`; 0 before any. */
    last(id: string, path: BrushFieldPath) {
      return presets.get(id)?.fields.get(path) ?? 0;
    },
    /** The number of the latest write of any field of preset `id`; 0 before any. */
    latest(id: string) {
      return presets.get(id)?.latest ?? 0;
    },
    /**
     * Records one write of the fields `paths` of preset `id` and returns its number. Writing no field records nothing
     * and returns the preset's `latest`.
     */
    record(id: string, paths: readonly BrushFieldPath[]) {
      if (!paths.length) {
        return presets.get(id)?.latest ?? 0;
      }

      const preset = presets.get(id) ?? { latest: 0, fields: new Map<BrushFieldPath, number>() };
      presets.set(id, preset);
      preset.latest = ++sequence;
      for (const path of paths) {
        preset.fields.set(path, sequence);
      }

      setVersion((value) => value + 1);
      return sequence;
    },
    /** Drops the writes of preset `id`, as when it is deleted. */
    forget(id: string) {
      if (presets.delete(id)) {
        setVersion((value) => value + 1);
      }
    }
  };
}

import type { Brush } from '@app-game/paint-core/brush';
import type { StrokeSettings } from '@app-game/paint-core/strokeSettings';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import type { BrushDocumentField } from './brushDocumentFields';

/**
 * Paint's own brush settings as separate fields, the stroke's member by member: what the board and the brush studio
 * both write. The engine, the tool and the colors are not among them: the engine follows from the brush document,
 * whose own fields ({@link BrushDocumentField}) only the studio writes, and the colors are the user's.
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

/**
 * Anything the write ledger versions under a preset: Paint's fields, the fields of the preset's document, and
 * `document`, the preset's accepted document edit as a whole (set, restored, reset or saved). The brush tools version
 * their own state outside presets as `tools.*` fields under the preset id `''`.
 */
export type BrushField = BrushFieldPath | BrushDocumentField | 'document' | `tools.${string}`;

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
 * Who writes brush fields, from the weakest to the strongest: two writes of one clock are ordered by their writers.
 * `restore` is state stored by an earlier page, `engine` an asynchronous result (an ABR resolution, an upload), `studio`
 * the brush studio's edits and Cancel, `board` direct changes of the brush by the board, shortcuts and MCP.
 */
export const brushWriters = ['restore', 'engine', 'studio', 'board'] as const;

/** One of {@link brushWriters}. */
export type BrushWriter = (typeof brushWriters)[number];

/**
 * A Lamport version: the ledger's clock when the write was made, or, for an asynchronous result, when the work that
 * produced it was dispatched, and who wrote it. Versions are totally ordered by `clock`, then by writer rank.
 */
export type BrushVersion = { readonly clock: number; readonly writer: BrushWriter };

/** Orders two versions: negative when `a` is older, 0 when the same, positive when newer. Never written is oldest. */
export function compareVersions(a: BrushVersion | undefined, b: BrushVersion | undefined): number {
  if (!a || !b) {
    return (a ? 1 : 0) - (b ? 1 : 0);
  }

  return a.clock - b.clock || brushWriters.indexOf(a.writer) - brushWriters.indexOf(b.writer);
}

/**
 * The write ledger of brush fields: last writer wins per preset and field ({@link BrushField}), by Lamport version.
 *
 * - A write made now (`write`) ticks the clock and becomes the latest version of each field it names.
 * - Asynchronous work takes its version when it is dispatched (`dispatch`), and its result carries it. On arrival the
 *   result is merged field by field (`merge`): a field takes it only when no write since the dispatch overtook it, and
 *   the clock moves past the result's.
 * - A pending write published later (`holds`) keeps only the fields it is still the latest version of.
 * - Document fields nest: a write of an object, a removal taking it out included, or of `document`, the whole
 *   document, writes every field within it, so a field is overtaken by a newer write of itself, of an object holding
 *   it, or of a field within it.
 *
 * `last`, `latest`, `holds` and `overtakes` read the ledger as written, this turn included, and do not
 * subscribe; `version` does, and changes with every write recorded and every preset forgotten.
 */
export function createBrushFieldWrites() {
  let clock = 0;
  const presets = new Map<string, { latest: BrushVersion; fields: Map<BrushField, BrushVersion> }>();
  const notices = createTransactionalStore({ revision: 0 }, { shallow: true });

  return {
    /** Changes with every write recorded and every preset forgotten; reactive. */
    version: () => notices.state.revision,
    /**
     * Dispatches asynchronous work of `writer` now: ticks the clock and returns the version its result carries, newer
     * than every write made before and older than every write made after; see `merge`. Records nothing.
     */
    dispatch(writer: BrushWriter): BrushVersion {
      return { clock: ++clock, writer };
    },
    /** The latest version of the field `field` of preset `id` itself, nesting aside; `undefined` before any write. */
    last(id: string, field: BrushField) {
      return presets.get(id)?.fields.get(field);
    },
    /** The latest version of any field of preset `id`; `undefined` before any write. */
    latest(id: string) {
      return presets.get(id)?.latest;
    },
    /** Whether `version` is still the latest write of the field `field` of preset `id`, nesting included. */
    holds(id: string, field: BrushField, version: BrushVersion) {
      return compareVersions(presets.get(id)?.fields.get(field), version) === 0 && !overtakes(id, field, version);
    },
    /** Whether a write of `field` of preset `id` newer than `version` has been recorded, nesting included. */
    overtakes,
    /**
     * Records a write by `writer` of the fields `fields` of preset `id`, made now, and returns its version. Writing no
     * field records nothing and returns the preset's `latest`.
     */
    write(id: string, fields: Iterable<BrushField>, writer: BrushWriter): BrushVersion | undefined {
      const names = [...fields];
      if (!names.length) {
        return presets.get(id)?.latest;
      }

      const version = { clock: ++clock, writer };
      record(id, names, version);
      return version;
    },
    /**
     * Merges the fields `fields` of an asynchronous result carrying `version` (see `dispatch`) into preset `id`: each field
     * no write at least as new overtook, nesting included, takes `version`; the others keep theirs. Returns the fields
     * taken.
     */
    merge(id: string, fields: Iterable<BrushField>, version: BrushVersion): BrushField[] {
      const taken = [...fields].filter((field) => !overtakes(id, field, version, true));
      clock = Math.max(clock, version.clock) + 1;
      if (taken.length) {
        record(id, taken, version);
      }

      return taken;
    },
    /** Drops the writes of preset `id`, as when it is deleted. */
    forget(id: string) {
      if (presets.delete(id)) {
        notify();
      }
    }
  };

  /**
   * Whether a write of `field` of preset `id` newer than `version`, or with `orSame` as new, has been recorded: of the
   * field itself, of an object or the document holding it, or of a field within it.
   */
  function overtakes(id: string, field: BrushField, version: BrushVersion, orSame = false) {
    const fields = presets.get(id)?.fields;
    if (!fields) {
      return false;
    }

    const newer = (other: BrushVersion | undefined) => {
      const order = compareVersions(other, version);
      return order > 0 || (orSame && order === 0);
    };
    if (newer(fields.get(field))) {
      return true;
    }

    if (field !== 'document' && !field.startsWith('/')) {
      return false;
    }

    if (field !== 'document' && newer(fields.get('document'))) {
      return true;
    }

    for (let end = field.lastIndexOf('/'); end > 0; end = field.lastIndexOf('/', end - 1)) {
      if (newer(fields.get(field.slice(0, end) as BrushField))) {
        return true;
      }
    }

    const within = field === 'document' ? '/' : field + '/';
    for (const [other, written] of fields) {
      if (other.startsWith(within) && newer(written)) {
        return true;
      }
    }

    return false;
  }

  function record(id: string, fields: readonly BrushField[], version: BrushVersion) {
    const preset = presets.get(id) ?? { latest: version, fields: new Map<BrushField, BrushVersion>() };
    presets.set(id, preset);
    if (compareVersions(version, preset.latest) > 0) {
      preset.latest = version;
    }

    for (const field of fields) {
      preset.fields.set(field, version);
    }

    notify();
  }

  function notify() {
    notices.transact((draft) => {
      draft.revision++;
    });
  }
}

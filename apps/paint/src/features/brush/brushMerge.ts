import type { Brush } from '@app-game/paint-core/brush';
import { applyPreset, presetChanges, type BrushLibrary, type BrushPreset } from '../brush-library';
import { documentChanges, putDocumentFields } from './brushDocumentFields';
import {
  brushField,
  brushFieldPaths,
  putBrushField,
  type BrushField,
  type BrushFieldPath,
  type BrushVersion,
  type createBrushFieldWrites
} from './brushFieldWrites';
import {
  brushSlots,
  sharedSizeOwner,
  sizeKeys,
  toolFields,
  type BrushSlot,
  type DocumentEdit,
  type RestoredTools,
  type ToolField,
  type ToolState
} from './brushToolState';

type Ledger = Pick<ReturnType<typeof createBrushFieldWrites>, 'merge' | 'overtakes'>;

/**
 * Claims fields in the ledger once per preset, even when both slots use it. The caller has already
 * accepted document edits and publishes the result synchronously. Neither input snapshot is modified.
 */
export function mergeRestoredTools(
  staged: ToolState,
  { state, published }: RestoredTools,
  at: BrushVersion,
  writes: Ledger,
  find: BrushLibrary['find'],
  documentEdit: (id: string) => DocumentEdit | undefined
): ToolState {
  const restored = { ...state, slots: { ...state.slots } };
  for (const slot of brushSlots) {
    const entry = state.slots[slot];
    const draft = documentEdit(entry.preset);
    if (draft) {
      // An ABR edit can supersede the native round document. Keep the settings published with that edit.
      const source = draft.engine?.id === 'abr' && entry.brush.engine?.id !== 'abr'
        ? published[slot] ?? entry.brush
        : entry.brush;
      restored.slots[slot] = { ...entry, brush: { ...source, tool: entry.brush.tool, engine: draft.engine } };
    }
  }

  const taken = new Set(writes.merge('', toolFields, at));
  const take = <T>(field: ToolField, ours: T, theirs: T) => (taken.has(field) ? theirs : ours);
  /** The brush fields of each preset the restore takes, merged once per preset. */
  const takenFields = new Map<string, Set<BrushField>>();
  const fieldsFor = (id: string) => {
    if (!takenFields.has(id)) {
      takenFields.set(id, new Set(writes.merge(id, brushFieldPaths, at)));
    }

    return takenFields.get(id)!;
  };
  /** The brush `base` with each brush field of preset `id`, from whichever side wins it; `slot` holds the preset. */
  const mergeFields = (id: string, base: Brush, slot?: BrushSlot) => {
    const fields = fieldsFor(id);
    const brush = { ...base };
    for (const path of brushFieldPaths) {
      const value = presetValue(find, fields.has(path) ? restored : staged, id, path, slot);
      if (value !== undefined) {
        putBrushField(brush, brush, path, value);
      }
    }

    return brush;
  };

  const merged: ToolState = {
    ...staged,
    tool: take('tools.tool', staged.tool, restored.tool),
    slot: take('tools.slot', staged.slot, restored.slot),
    eraserMode: take('tools.eraserMode', staged.eraserMode, restored.eraserMode),
    sharedSize: take('tools.sharedSize', staged.sharedSize, restored.sharedSize),
    colors: {
      color: take('tools.color', staged.colors.color, restored.colors.color),
      backgroundColor: take('tools.backgroundColor', staged.colors.backgroundColor, restored.colors.backgroundColor)
    },
    changes: {}
  };
  for (const slot of brushSlots) {
    const ours = staged.slots[slot];
    const theirs = restored.slots[slot];
    const id = take(`tools.${slot}.preset`, ours.preset, theirs.preset);
    // The stored slot keeps what it holds besides the brush, a sampled document for one, while it has the preset.
    const entry = id === theirs.preset ? theirs : ours;
    const engine = documentEdit(id)?.engine ?? entry.brush.engine;
    const brush = { ...mergeFields(id, entry.brush, slot), engine };
    // A shared size is the slot's own, whatever preset it has: merged under the slot.
    if (merged.sharedSize) {
      const sizeTaken = writes.merge(sharedSizeOwner(slot), ['size'], at).length > 0;
      brush.size = (sizeTaken ? theirs : ours).brush.size;
    }

    merged.slots = { ...merged.slots, [slot]: { ...entry, brush } };
  }

  // Each preset's remembered changes, merged from both sides' remembered changes field by field: a slot using the
  // preset may draw with other values, as two slots on one preset may (see `mergeChanges`).
  for (const id of new Set([...Object.keys(staged.changes), ...Object.keys(restored.changes)])) {
    const preset = find(id);
    if (!preset) {
      // Not loaded, so not written since: its stored changes come back as they are.
      merged.changes[id] = (restored.changes[id] ?? staged.changes[id])!;
      continue;
    }

    const fields = fieldsFor(id);
    const changes = mergeChanges(writes, preset, merged, staged.changes[id], restored.changes[id], fields, at);
    if (changes) {
      merged.changes[id] = changes;
    }
  }

  return merged;
}

/** Selects document edits without claiming them. Recheck after resolving assets and before committing. */
export function mergeDraft(
  writes: Pick<Ledger, 'overtakes'>,
  id: string,
  ours: string,
  text: string,
  at: BrushVersion
) {
  const changes = documentChanges(ours, text);
  const taken = [...changes.keys()].filter((field) => !writes.overtakes(id, field, at));
  if (!taken.length) {
    return undefined;
  }

  return {
    text: taken.length === changes.size
      ? text
      : putDocumentFields(ours, new Map(taken.map((field) => [field, changes.get(field)]))),
    taken
  };
}

/**
 * The remembered changes of `preset` merged from `ours` and `theirs`, an asynchronous result of `version`, both its
 * remembered changes in `staged`'s terms; `undefined` without any. Each of Paint's fields `taken` names comes from
 * `theirs`, every other from `ours`. The keys the ledger does not version under the preset follow the fields that
 * hold them: the engine (a ribbon's nib) the preset's `document`, the colors the tools' own colors; each comes from
 * `theirs` unless a write since `version` overtook that field. While sizes are shared a preset's size is no change of
 * it, but the size it remembers from before stays, from the side that wins the size.
 */
export function mergeChanges(
  writes: Pick<Ledger, 'overtakes'>,
  preset: BrushPreset,
  staged: ToolState,
  ours: Partial<Brush> | undefined,
  theirs: Partial<Brush> | undefined,
  taken: ReadonlySet<BrushField>,
  version: BrushVersion
): Partial<Brush> | undefined {
  const base = staged.slots.brush.brush;
  const sides = { ours: applyPreset(base, preset, ours ?? {}), theirs: applyPreset(base, preset, theirs ?? {}) };
  const brush = { ...sides.ours };
  for (const path of brushFieldPaths) {
    if (taken.has(path)) {
      putBrushField(brush, brush, path, brushField(sides.theirs, path));
    }
  }

  if (!writes.overtakes(preset.id, 'document', version)) {
    brush.engine = sides.theirs.engine;
  }

  for (const key of ['color', 'backgroundColor'] as const) {
    if (!writes.overtakes('', `tools.${key}`, version)) {
      brush[key] = sides.theirs[key]!;
    }
  }

  const changes = presetChanges(preset, brush, sizeKeys(staged));
  const size = (taken.has('size') ? theirs : ours)?.size;
  if (staged.sharedSize && size !== undefined) {
    changes.size = size;
  }

  return Object.keys(changes).length ? changes : undefined;
}

/**
 * The value of the field `path` of preset `id` in `state`: in the brush of `slot` or another slot using the preset,
 * else in its remembered changes, else in its saved settings; `undefined` where none has it.
 */
function presetValue(
  find: BrushLibrary['find'],
  state: ToolState,
  id: string,
  path: BrushFieldPath,
  slot?: BrushSlot
) {
  const holder =
    slot && state.slots[slot].preset === id ? slot : brushSlots.find((name) => state.slots[name].preset === id);
  if (holder) {
    return brushField(state.slots[holder].brush, path);
  }

  const changed = state.changes[id] && brushField(state.changes[id], path);
  return changed !== undefined ? changed : brushField(find(id)?.settings ?? {}, path);
}

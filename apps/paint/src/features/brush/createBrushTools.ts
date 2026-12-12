import type { AbrBrushSettings } from '@app-game/abr-paint/engine';
import type { BrushResource } from '@app-game/abr-paint/resources';
import type { Brush } from '@app-game/paint-core/brush';
import type { Result } from 'neverthrow';
import { createEffect, createMemo } from 'solid-js';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import type { PaintError } from '../../shared/errors';
import {
  applyPreset,
  defaultPresetGroups,
  maxBrushSize,
  patchAbrValues,
  presetChanges,
  presetSettings,
  readNativePreset,
  roundDocumentText,
  syncAbrPreset,
  type BrushLibrary,
  type BrushPreset,
  type
  BrushStorage,
  type PresetGroup
} from '../brush-library';
import { documentChanges, putDocumentFields } from './brushDocumentFields';
import {
  brushField,
  brushFieldPaths,
  changedBrushFields,
  createBrushFieldWrites,
  putBrushField,
  type
  BrushField,
  type BrushFieldPath,
  type BrushVersion,
  type BrushWriter
} from './brushFieldWrites';
import {
  type DocumentEdit,
  type PaintTool,
  type BrushSlot,
  type EraserMode,
  type ToolSnapshot,
  type
  BrushSelection,
  type FieldOwner,
  sharedSizeOwner,
  brushSlots,
  toolFields,
  type ToolField,
  changedToolFields,
  type ToolState,
  initialState,
  sizeKeys,
  defaultSlot,
  withoutSizes
} from './brushToolState';
import { validEdit, storedBrushTools, readBrushTools, resolveStoredDraft, type RestoredTools } from './brushToolStorage';

export type { PaintTool, BrushSlot, EraserMode, ToolSnapshot, BrushSelection, FieldOwner } from './brushToolState';
export { sharedSizeOwner } from './brushToolState';

/**
 * Owns the active tool and the brush settings captured by the next stroke. The brush and the eraser each use a preset
 * from the library and keep their own brush, restored when the tool is chosen again; colors are shared.
 *
 * The eraser either erases with the brush, through `clear` (its `clear` mode), keeping only its own size, or erases
 * with its own preset (its `preset` mode). A brush that cannot erase, such as a Mixer Brush, falls back on the
 * eraser's preset.
 *
 * Settings changed on the fly are remembered per preset: choosing a preset again restores them, until the preset is
 * reset or saved. While sizes are shared, presets do not change the size: each tool keeps its own.
 *
 * Every change is recorded in the write ledger (`writes`, see `createBrushFieldWrites`) field by field, under the field's
 * owner: the tools' own fields under `''`, a brush field under the preset of the slot whose brush holds it (`owner`),
 * and a size, while sizes are shared, under the slot itself. A command records every field it assigns, those keeping
 * their value included: choosing a preset records the tool and the slot's preset, resetting a preset all of its fields
 * and its whole document. An asynchronous result, a stored copy selected or its source put back included, takes its
 * version when its work is dispatched and is merged field by field as it lands.
 *
 * With `storage`, the tool state is restored after loading the presets it uses, and only those, and saved after every
 * change. The restore is merged field by field, last writer wins: it is an asynchronous result dispatched at setup, so
 * every field the user writes before it lands keeps the user's value and only the others take the stored one, those of
 * presets no tool uses and each field of a stored document edit included. Must be created within a Solid owner.
 *
 * Commands compose within one event: each builds on the state the previous one staged (`createTransactionalStore`),
 * while reactive reads show it from the next flush.
 */
export function createBrushTools(options: {
  library: Pick<BrushLibrary, 'find' | 'load' | 'add' | 'addStored' | 'update' | 'remove'> &
    Partial<Pick<BrushLibrary, 'assets'>>;
  onError?: (message: string) => void;
  storage?: Pick<BrushStorage, 'readState' | 'writeState'>;
  /**
   * The erasing version of a brush, with the same tip and dynamics; `undefined` when its engine cannot erase with it.
   * Default {@link clearRoundBrush}, for the round engines.
   */
  clear?: (brush: Brush) => Brush | undefined;
}) {
  const clear = options.clear ?? clearRoundBrush;
  const initial = documentSlots(initialState(), undefined, {});
  /** The tool state, the selection it makes, and the accepted document edits by preset id. */
  const store = createTransactionalStore<{
    tools: ToolState;
    selection: BrushSelection;
    edits: Readonly<Record<string, DocumentEdit>>;
  }>(
    { tools: initial, selection: { preset: selectedPreset(initial), generation: 0 }, edits: Object.create(null) },
    { shallow: true }
  );
  /** The tool state as published; reactive. */
  const state = () => store.state.tools;
  /** The selection as published; reactive. */
  const selection = () => store.state.selection;
  /** The tool state as staged, this event's commands included; not reactive. */
  const current = () => store.peek((s) => s.tools);
  const brush = createMemo(() => toolBrush(state(), state().slot));
  const writes = createBrushFieldWrites();
  /**
   * Each preset's changes but its size, as `asDrawn` shows them; unchanged while only sizes or colors change, so the
   * samples of every preset do not follow each stroke of a slider.
   */
  const characters = createMemo(() => withoutSizes(state().changes), {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b)
  });
  let lastBrush: { state: ToolState; brush: Brush } | undefined;
  /** The brush as last written, one object per tool state. */
  const currentBrush = () => {
    const staged = current();
    if (lastBrush?.state !== staged) {
      lastBrush = { state: staged, brush: toolBrush(staged, staged.slot) };
    }

    return lastBrush.brush;
  };
  /** Changes are saved once the stored state has been read, so the initial state never overwrites it. */
  let persisting = false;
  /** Resolves once the stored state has been merged in, or when there was none to merge. */
  const loaded = restore();
  createEffect(
    () => [store.state.tools, store.state.edits] as const,
    ([value]) => {
      if (persisting) {
        persist(value);
      }
    }
  );

  return {
    /** Settings captured by the next stroke of the active brush tool, or of the last one under another tool. */
    brush,
    tool: () => state().tool,
    /** The brush tool whose settings the next stroke uses: the active tool, or the last brush tool under another. */
    slot: () => state().slot,
    /** The preset the active brush tool paints with; the brush's preset while the eraser erases with the brush. */
    preset: () => state().slots[presetSlot(state())].preset,
    /**
     * `preset` with its selection generation, which grows by one whenever `preset` changes, so that a preset left and
     * chosen again, even within one turn, is told from one never left. Reactive; see `currentSelection`.
     */
    selection,
    /** `selection` as last written, this turn's changes included; not reactive, even read in a tracking scope. */
    currentSelection: () => store.peek((s) => s.selection),
    /**
     * `brush` as last written, this turn's changes included; one object until the tool state changes. Not reactive,
     * even read in a tracking scope.
     */
    currentBrush,
    /**
     * The write ledger of `brush`'s fields: every change of a field of the brush, whoever makes it, is recorded under
     * the preset `preset` names, and the brush studio records its edits, those of the preset's document included, there
     * when it makes them; see `createBrushFieldWrites`. The tools' own state outside presets is recorded under the id
     * `''` as `tools.*` fields.
     */
    writes,
    /** Settings of `id` changed on the fly, relative to the saved preset; `undefined` when unchanged. */
    changes: (id: string) => state().changes[id] ?? (documentEdit(id) ? {} : undefined),
    /**
     * `preset` as the tools draw with it now: its saved settings with the changes made to it on the fly and its accepted
     * document edit, as `savePreset` would save them, for samples that show the brush as it will draw. The size stays
     * the saved one: it is the tool's, changed all the time, and a sample shows the brush's character at the size it
     * was saved with. `preset` itself while it has no other change. Reactive.
     */
    asDrawn(preset: BrushPreset): BrushPreset {
      const changes = characterChanges(preset.id);
      const edit = documentEdit(preset.id);
      if (!changes && !edit) {
        return preset;
      }

      return {
        ...preset,
        settings: { ...preset.settings, ...changes, ...(edit && { engine: edit.engine }) },
        ...(edit && { abrDocument: edit.abrDocument })
      };
    },
    /**
     * Whether the preset `id` differs from its saved state: changed on the fly or edited in the studio, its size aside
     * (see `asDrawn`). Reactive.
     */
    modified(id: string) {
      return characterChanges(id) !== undefined || documentEdit(id) !== undefined;
    },
    /** Presets do not change the size; each tool keeps its own size instead. */
    sharedSize: () => state().sharedSize,
    /** Whether the eraser erases with the brush (`clear`) or uses its own preset (`preset`). */
    eraserMode: () => state().eraserMode,
    /**
     * Whether the eraser's strokes erase with the brush's preset now: its `clear` mode with a brush that can erase. The
     * studio then edits the brush's preset, which `preset` names.
     */
    erasesWithBrush: () => erasesWithBrush(state()),
    /** The current brush can erase; otherwise the eraser uses its own preset even in `clear` mode. */
    canClear: () => clear(toolBrush(state(), 'brush')) !== undefined,
    loaded,
    /** Presets chosen for the brush and the eraser, for uploading their images to a new engine. */
    presets(): BrushPreset[] {
      return brushSlots.flatMap((slot) => {
        const preset = options.library.find(current().slots[slot].preset);
        return preset ? [preset] : [];
      });
    },
    /** Switches tools, keeping colors and restoring the chosen brush tool's own settings. */
    chooseTool(next: PaintTool) {
      const staged = current();
      const slotted = next === 'brush' || next === 'eraser';
      setState(
        { ...staged, tool: next, slot: slotted ? next : staged.slot },
        { assigns: slotted ? ['tools.tool', 'tools.slot'] : ['tools.tool'] }
      );
    },
    /** The eraser's settings with the current colors, for the pen's eraser end. */
    eraser(): Brush {
      return toolBrush(current(), 'eraser');
    },
    /** The settings `slot` draws with as staged, with the current colors; see `eraser`. */
    slotBrush: (slot: BrushSlot): Brush => toolBrush(current(), slot),
    updateBrush,
    /**
     * Who owns the field `path` of the brush the next stroke uses, as staged: the slot whose brush holds it and the id
     * the write ledger records it under, the slot's preset. The eraser erasing with the brush owns its size, the
     * brush's preset every other field. While sizes are shared, a slot's size is the slot's own, recorded under
     * {@link sharedSizeOwner}.
     */
    owner: (path: BrushFieldPath) => ownerOf(current(), path),
    /**
     * Whether `owner`, as `owner` gave it, still owns its fields in its slot: the slot still uses its preset, or it is
     * the slot's own shared size.
     */
    ownerStands: (owner: FieldOwner) =>
      owner.preset === sharedSizeOwner(owner.slot) || current().slots[owner.slot].preset === owner.preset,
    /**
     * Holds the accepted edit of the preset `id`'s document until Save or Save As, including its newly generated masks:
     * any brush's, a round brush's with a Photoshop group on or dormant too. `engine` is what the document resolved to,
     * absent for Paint's round renderer.
     */
    setDocumentEdit(id: string, abrDocument: string, engine: Brush['engine'], resources: readonly BrushResource[]) {
      editDocument(id, { base: options.library.find(id)?.abrDocument, abrDocument, engine, resources }, 'studio');
    },
    /** The accepted document edit of the preset `id`, if any; see `setDocumentEdit`. */
    documentEdit,
    /** The text of the preset `id`'s accepted document edit, if any; reactive. */
    documentText(id: string) {
      return documentEdit(id)?.abrDocument;
    },
    /**
     * Puts back `edit`, as `documentEdit` gave it, or no edit at all. With `dispatched`, the version of asynchronous
     * work (`writes.dispatch`) that puts it back as it ends, the document is put back as one field: only while nothing
     * in it was written since.
     */
    restoreDocumentEdit(id: string, edit: DocumentEdit | undefined, dispatched?: BrushVersion) {
      if (!dispatched) {
        editDocument(id, edit, 'studio');
      } else if (writes.merge(id, ['document'], dispatched).length) {
        editDocument(id, edit, 'studio', { merged: true });
      }
    },
    /** The images of the preset `id`'s accepted document edit, if any. */
    editedResources: (id: string) => documentEdit(id)?.resources,
    /**
     * Makes `slot` use the preset with `id`, restoring its remembered changes, and activates that tool. Choosing a
     * preset for the eraser switches it to its `preset` mode. The preset's images must already be resident in the
     * engine. Unknown ids are ignored.
     *
     * With `dispatched`, the version of an asynchronous choice (`writes.dispatch`) whose result lands now, the choice is
     * merged field by field instead: the slot takes the preset only while no later write chose another, and the tool,
     * the slot and the eraser mode change only where nothing was written since, so a tool chosen meanwhile stays.
     */
    selectPreset(id: string, slot: BrushSlot, dispatched?: BrushVersion) {
      const preset = options.library.find(id);
      if (!preset || preset.unavailable) {
        return;
      }

      const staged = current();
      const next = applyPreset(staged.slots[slot].brush, preset, staged.changes[id], sizeKeys(staged));
      const edit = documentEdit(id);
      if (edit) {
        next.engine = edit.engine;
      }
      const colors = {
        color: next.color,
        backgroundColor: next.backgroundColor ?? staged.colors.backgroundColor
      };
      const colored = preset.settings.color !== undefined;
      const assigns: ToolField[] = [
        `tools.${slot}.preset`,
        'tools.tool',
        'tools.slot',
        ...(slot === 'eraser' ? (['tools.eraserMode'] as const) : []),
        ...(colored ? (['tools.color', 'tools.backgroundColor'] as const) : [])
      ];
      const taken = new Set(dispatched ? writes.merge('', assigns, dispatched) : assigns);
      if (!taken.has(`tools.${slot}.preset`)) {
        return;
      }

      const take = <T>(field: ToolField, ours: T, theirs: T) => (taken.has(field) ? theirs : ours);
      setState(
        {
          ...staged,
          tool: take('tools.tool', staged.tool, slot),
          slot: take('tools.slot', staged.slot, slot),
          eraserMode: take('tools.eraserMode', staged.eraserMode, slot === 'eraser' ? 'preset' : staged.eraserMode),
          colors: {
            color: take('tools.color', staged.colors.color, colors.color),
            backgroundColor: take('tools.backgroundColor', staged.colors.backgroundColor, colors.backgroundColor)
          },
          slots: { ...staged.slots, [slot]: { preset: id, brush: next } }
        },
        dispatched ? { merged: true } : { assigns }
      );
    },
    /** Erases with the brush, or with the eraser's own preset. */
    setEraserMode(mode: EraserMode) {
      setState({ ...current(), eraserMode: mode }, { assigns: ['tools.eraserMode'] });
    },
    /**
     * Discards the changes of `id`; tools using it return to its saved settings, keeping shared sizes. Resetting the
     * selected preset starts a new selection generation, so edits of it still resolving never publish.
     */
    resetPreset(id: string) {
      const preset = options.library.find(id);
      if (!preset) {
        return;
      }

      editDocument(id, undefined, 'board', { whole: true });
      const staged = current();
      const changes = without(staged.changes, id);
      const slots = { ...staged.slots };
      for (const slot of brushSlots) {
        if (slots[slot].preset === id) {
          slots[slot] = { preset: id, brush: applyPreset(slots[slot].brush, preset, {}, sizeKeys(staged)) };
        }
      }

      setState({ ...staged, changes, slots }, { invalidate: id, fields: { [id]: brushFieldPaths } });
    },
    /** Saves the active brush's changes into its preset. Built-in presets cannot be overwritten; use `savePresetAs`. */
    savePreset() {
      const staged = current();
      const preset = options.library.find(staged.slots[presetSlot(staged)].preset);
      if (!preset || preset.builtIn) {
        return;
      }

      const edit = documentEdit(preset.id);
      options.library.update(
        preset.id,
        {
          settings: { ...preset.settings, ...staged.changes[preset.id], ...(edit && { engine: edit.engine }) },
          ...(edit && { abrDocument: edit.abrDocument, resourceIds: edit.resources.map((r) => r.id) })
        },
        edit?.resources
      );
      editDocument(preset.id, undefined, 'board');
      setState({ ...staged, changes: without(staged.changes, preset.id) });
    },
    /**
     * Saves the active tool's brush as a new preset carrying `groups` (the `tip` group always) and selects it for that
     * tool; an eraser erasing with the brush is saved as an erasing preset and switches to its `preset` mode. The new
     * preset references the current preset's images. Returns the new preset. The library writes it in the background.
     */
    savePresetAs(name: string, groups: readonly PresetGroup[] = defaultPresetGroups): BrushPreset {
      const copy = copyOfActive(name, groups);
      return selectCopy(copy, options.library.add(copy.preset, copy.resources));
    },
    /**
     * Saves the active tool's brush as a new preset as `savePresetAs` does, but selects it only once storage has
     * written it (`BrushLibrary.addStored`): a refused write leaves the library and the tools as they were and fails
     * with the library's `storage` error. The source preset keeps its changes and document edit; see `restoreChanges`.
     *
     * The selection is an asynchronous result of `dispatched`, the version taken before storage writes (default: when
     * called): the slot takes the copy, and the eraser its `preset` mode, only where nothing was written since.
     */
    async savePresetAsStored(
      name: string,
      groups: readonly PresetGroup[] = defaultPresetGroups,
      dispatched: BrushVersion = writes.dispatch('board')
    ): Promise<Result<BrushPreset, PaintError>> {
      const copy = copyOfActive(name, groups);
      const added = await options.library.addStored(copy.preset, copy.resources);
      return added.map((preset) => selectCopy(copy, preset, dispatched));
    },
    /** The settings of `id` changed on the fly as remembered, apart from its document edit; see `restoreChanges`. */
    rememberedChanges: (id: string): Partial<Brush> | undefined => current().changes[id],
    /**
     * Puts back the remembered changes of `id`, as `rememberedChanges` gave them, or none, as asynchronous work of the
     * version `dispatched` (`writes.dispatch`) ends: field by field, each field nothing wrote since takes them. Choosing
     * the preset again applies them. For a preset no tool uses, as the source of a copy just saved; a tool using it
     * keeps its brush.
     */
    restoreChanges(id: string, changes: Partial<Brush> | undefined, dispatched: BrushVersion) {
      const preset = options.library.find(id);
      if (!preset) {
        return;
      }

      const staged = current();
      const taken = new Set(writes.merge(id, brushFieldPaths, dispatched));
      const merged = mergeChanges(preset, staged, staged.changes[id], changes, taken, dispatched);
      setState(
        { ...staged, changes: merged ? { ...staged.changes, [id]: merged } : without(staged.changes, id) },
        { merged: true }
      );
    },
    /** Deletes a user preset, its changes and its writes; tools using it stop using it, see `abandonPreset`. */
    deletePreset(id: string) {
      editDocument(id, undefined, 'board', { whole: true });
      options.library.remove(id);
      abandonPreset(id);
      const staged = current();
      setState({ ...staged, changes: without(staged.changes, id) });
      writes.forget(id);
    },
    abandonPreset,
    /** Shares one size per tool between its presets, or lets every preset keep its own size. */
    setSharedSize(shared: boolean) {
      setState({ ...current(), sharedSize: shared }, { assigns: ['tools.sharedSize'] });
    },
    /** Exchanges the foreground and background colors. */
    swapColors() {
      const staged = current();
      setState(
        { ...staged, colors: { color: staged.colors.backgroundColor, backgroundColor: staged.colors.color } },
        { assigns: ['tools.color', 'tools.backgroundColor'] }
      );
    },
    resetColors() {
      setState(
        { ...current(), colors: { color: '#000000', backgroundColor: '#ffffff' } },
        { assigns: ['tools.color', 'tools.backgroundColor'] }
      );
    },
    /** Scales the brush size, limited to 1–512 px, or 1–5000 px for ABR presets. */
    scaleSize(factor: number) {
      const staged = currentBrush();
      updateBrush({ size: Math.max(1, Math.min(maxBrushSize(staged), staged.size * factor)) });
    },
    /** The whole tool state as it is now, for putting it back with `restoreSnapshot`. */
    snapshot: (): ToolSnapshot => current(),
    /**
     * Puts back the tool state of a `snapshot`: the tool, each brush tool's preset and settings, their changes and the
     * colors. Only what differs from the snapshot is written, so a write still pending of a field the snapshot keeps
     * publishes. The snapshot's presets must still be resident in the engine; see `createPresetUploads`.
     */
    restoreSnapshot(snapshot: ToolSnapshot) {
      setState(snapshot as ToolState);
    }
  };

  /**
   * The new preset `savePresetAs` saves for the active tool, its new images, and the slot and brush it is selected
   * for; see `selectCopy`.
   */
  function copyOfActive(name: string, groups: readonly PresetGroup[]) {
    const staged = current();
    const saved = currentBrush();
    const source = options.library.find(staged.slots[presetSlot(staged)].preset);
    const edit = source && documentEdit(source.id);
    const settings = presetSettings(saved, groups);
    // A round brush's document edit carries its Photoshop groups, switched on or dormant, into the copy.
    let document = edit?.abrDocument ?? (saved.engine?.id === 'abr' ? source?.abrDocument : undefined);
    // Clear-mode erasing overrides the runtime blend without changing the source preset.
    // A standalone copy needs the same mode in its editable Photoshop tool options.
    if (document && settings.engine?.id === 'abr') {
      const abr = settings.engine.settings as AbrBrushSettings;
      if (abr.blendMode === 'Cler' && abr.values.tool.type !== 'ErTl' && abr.values.tool.mode !== 'Cler') {
        const values = { ...abr.values, tool: { ...abr.values.tool, mode: 'Cler' } };
        document = patchAbrValues(document, values);
        settings.engine = { ...settings.engine, settings: { ...abr, values } };
      }
    }

    const preset: Omit<BrushPreset, 'id' | 'builtIn'> = {
      name,
      settings,
      derivedFrom: source?.id,
      paintbrush: source?.paintbrush,
      ...(document && { abrDocument: document, assetIds: source?.assetIds, abrArchive: source?.abrArchive }),
      resourceIds: edit?.resources.map((r) => r.id) ?? source?.resourceIds ?? []
    };
    return { preset, resources: edit?.resources, slot: staged.slot, brush: saved };
  }

  /** The changes of preset `id` but its size, as `asDrawn` shows them; `undefined` without any. Reactive. */
  function characterChanges(id: string): Partial<Brush> | undefined {
    return characters()[id];
  }

  /**
   * Makes the slot `copy` was saved from use `added`, the preset saved from it, with the brush it was saved with. With
   * `dispatched`, the version of the save, the choice is merged field by field as `selectPreset` merges one.
   */
  function selectCopy(copy: ReturnType<typeof copyOfActive>, added: BrushPreset, dispatched?: BrushVersion) {
    const assigns: ToolField[] = [
      `tools.${copy.slot}.preset`,
      ...(copy.slot === 'eraser' ? (['tools.eraserMode'] as const) : [])
    ];
    const taken = new Set(dispatched ? writes.merge('', assigns, dispatched) : assigns);
    if (!taken.has(`tools.${copy.slot}.preset`)) {
      return added;
    }

    const staged = current();
    setState(
      {
        ...staged,
        eraserMode: taken.has('tools.eraserMode') ? 'preset' : staged.eraserMode,
        slots: {
          ...staged.slots,
          [copy.slot]: { preset: added.id, brush: { ...copy.brush, engine: added.settings.engine } }
        }
      },
      dispatched ? { merged: true } : { assigns }
    );
    return added;
  }

  /**
   * Stages `next` and records in the write ledger, as written by `writer` (default `board`), every field it writes: each
   * tool field it changes or `assigns`; in each slot keeping its preset, each brush field of the slot's brush it changes
   * or names in `written`, under its owner (the slot's preset, or the slot itself for a shared size; a size under the
   * slot too), but those named in `published`, a pending write published with its own version; each field of a
   * preset's remembered changes it changes; and the fields `fields` names by preset, which a command assigns whatever
   * their values. A change of the
   * selected preset, or the selected preset named by `invalidate`, starts a new selection generation. With `merged`, a
   * result already merged into the ledger, nothing is recorded.
   */
  function setState(
    next: ToolState,
    options: {
      assigns?: readonly ToolField[];
      written?: Partial<Record<BrushSlot, readonly BrushFieldPath[]>>;
      published?: Partial<Record<BrushSlot, readonly BrushFieldPath[]>>;
      fields?: Readonly<Record<string, readonly BrushField[]>>;
      invalidate?: string;
      writer?: BrushWriter;
      merged?: boolean;
    } = {}
  ) {
    const { previous, slotted } = store.transact((draft) => {
      const previous = draft.tools;
      const slotted = documentSlots(next, previous, draft.edits);
      const preset = selectedPreset(slotted);
      if (preset !== draft.selection.preset || preset === options.invalidate) {
        draft.selection = { preset, generation: draft.selection.generation + 1 };
      }

      draft.tools = slotted;
      return { previous, slotted };
    });
    if (options.merged) {
      return;
    }

    const writer = options.writer ?? 'board';
    writes.write('', new Set([...changedToolFields(previous, slotted), ...(options.assigns ?? [])]), writer);
    const written = new Map<string, Set<BrushField>>();
    const record = (id: string, fields: Iterable<BrushField>) => {
      written.set(id, new Set([...(written.get(id) ?? []), ...fields]));
    };
    for (const slot of brushSlots) {
      const before = previous.slots[slot];
      const after = slotted.slots[slot];
      if (before.preset === after.preset) {
        const published = new Set(options.published?.[slot]);
        const changed = [...changedBrushFields(before.brush, after.brush), ...(options.written?.[slot] ?? [])];
        for (const path of changed.filter((field) => !published.has(field))) {
          record(ledgerId(slotted, slot, path), [path]);
          // The slot's size is the slot's own too, which it keeps once sizes are shared.
          if (path === 'size') {
            record(sharedSizeOwner(slot), [path]);
          }
        }
      }
    }

    if (previous.changes !== slotted.changes) {
      for (const id of new Set([...Object.keys(previous.changes), ...Object.keys(slotted.changes)])) {
        if (previous.changes[id] !== slotted.changes[id]) {
          record(id, changedRemembered(id, previous.changes[id], slotted.changes[id]));
        }
      }
    }

    for (const [id, fields] of Object.entries(options.fields ?? {})) {
      record(id, fields);
    }

    for (const [id, fields] of written) {
      writes.write(id, fields, writer);
    }
  }

  /**
   * The fields of preset `id` whose values differ between its remembered changes `before` and `after`, where a field
   * either leaves out has the preset's saved value.
   */
  function changedRemembered(id: string, before: Partial<Brush> | undefined, after: Partial<Brush> | undefined) {
    const saved = options.library.find(id)?.settings ?? {};
    const value = (changes: Partial<Brush> | undefined, path: BrushFieldPath) => {
      const changed = changes && brushField(changes, path);
      return changed !== undefined ? changed : brushField(saved, path);
    };
    return brushFieldPaths.filter((path) => value(before, path) !== value(after, path));
  }

  /** The preset the active brush tool paints with in `current`; see `preset`. */
  function selectedPreset(current: ToolState) {
    return current.slots[presetSlot(current)].preset;
  }

  /**
   * Keep the resolved brush for stroke start and for older readers of the stored state; `edits` are the accepted
   * document edits by preset id.
   */
  function documentSlots(
    next: ToolState,
    previous: ToolState | undefined,
    edits: Readonly<Record<string, DocumentEdit>>
  ): ToolState {
    const slots = { ...next.slots };
    for (const slot of brushSlots) {
      const entry = slots[slot];
      if (previous?.slots[slot] === entry) {
        continue;
      }
      if (entry.brush.engine?.id === 'abr') {
        // The round brush's document, left from before an ABR edit, no longer describes the slot.
        if (entry.nativeDocument !== undefined) {
          slots[slot] = { ...entry, nativeDocument: undefined };
        }

        const preset = options.library.find(entry.preset);
        const base = validEdit(edits, entry.preset, options.library.find)?.abrDocument ?? entry.sampledDocument ?? preset?.abrDocument;
        if (base && preset && entry.legacyBrush) {
          slots[slot] = {
            ...slots[slot],
            sampledDocument: syncAbrPreset(
              {
                ...preset,
                abrDocument: base,
                settings: entry.brush
              },
              true
            ).abrDocument
          };
        }
        continue;
      }
      if (entry.brush.engine && !['round', 'ribbon'].includes(entry.brush.engine.id)) {
        continue;
      }
      const preset = { id: entry.preset, name: slot, settings: entry.brush, resourceIds: [] };
      try {
        const resolved = readNativePreset(preset);
        slots[slot] = {
          preset: entry.preset,
          brush: { ...entry.brush, ...resolved.settings },
          nativeDocument: resolved.nativeDocument
        };
      } catch (cause) {
        options.onError?.('Could not convert ' + slot + ' slot: ' + String(cause));
        slots[slot] = { preset: entry.preset, brush: entry.brush };
      }
    }

    return { ...next, slots };
  }

  /**
   * Sets or removes the document edit of `id`, recording as written by `writer` the document fields it changes, or,
   * with `whole`, the whole document, as a reset assigns it; with `merged`, a result already merged into the ledger,
   * nothing. Drops the edits whose saved document has changed since.
   */
  function editDocument(
    id: string,
    edit: DocumentEdit | undefined,
    writer: BrushWriter,
    { whole = false, merged = false }: { whole?: boolean; merged?: boolean } = {}
  ) {
    const before = store.transact((draft) => {
      const before = validEdit(draft.edits, id, options.library.find)?.abrDocument;
      const edits: Record<string, DocumentEdit> = Object.create(null);
      for (const [key, value] of Object.entries(draft.edits)) {
        if (key !== id && validEdit(draft.edits, key, options.library.find) === value) {
          edits[key] = value;
        }
      }

      if (edit) {
        edits[id] = edit;
      }

      draft.edits = edits;
      return before;
    });
    if (!merged) {
      writes.write(id, whole ? ['document'] : changedDocumentFields(id, before, edit?.abrDocument), writer);
    }
  }

  /**
   * The fields of preset `id`'s document that accepting `after` as its edit instead of `before` changes; `undefined`
   * stands for no edit, the saved document. With neither an edit nor a saved document on one side, as a round preset
   * has, or a document that cannot be read, the whole document.
   */
  function changedDocumentFields(id: string, before: string | undefined, after: string | undefined): BrushField[] {
    const saved = options.library.find(id)?.abrDocument;
    const from = before ?? saved;
    const to = after ?? saved;
    if (from === to) {
      return [];
    }

    if (from === undefined || to === undefined) {
      return ['document'];
    }

    try {
      return [...documentChanges(from, to).keys()];
    } catch {
      return ['document'];
    }
  }

  /**
   * The accepted document edit of `id`, if it still edits the preset's saved document: as staged for commands, as
   * published in tracking scopes.
   */
  function documentEdit(id: string) {
    const edits = store.read((s) => s.edits);
    return validEdit(edits, id, options.library.find);
  }

  /**
   * Settings of a brush tool with the current colors. The eraser in `clear` mode erases with the brush at its own
   * size, unless the brush cannot erase; otherwise it erases with its own preset through `clear` too, so that any
   * preset chosen for it erases. A preset that cannot erase becomes a round eraser of its size.
   */
  function toolBrush(current: ToolState, slot: BrushSlot): Brush {
    const painting = { ...current.slots.brush.brush, ...current.colors };
    if (slot === 'brush') {
      return painting;
    }

    const cleared = erasesWithBrush(current)
      ? clear({ ...painting, size: current.slots.eraser.brush.size })
      : undefined;
    const own = { ...current.slots.eraser.brush, ...current.colors };
    return cleared ?? clear(own) ?? { ...own, engine: undefined, tool: 'eraser' };
  }

  function erasesWithBrush(current: ToolState) {
    return current.eraserMode === 'clear' && clear({ ...current.slots.brush.brush, ...current.colors }) !== undefined;
  }

  /** The slot whose preset the active tool paints with: the brush's while the eraser erases with the brush. */
  function presetSlot(current: ToolState): BrushSlot {
    return current.slot === 'eraser' && erasesWithBrush(current) ? 'brush' : current.slot;
  }

  /**
   * Tools using `id` return to their default preset, keeping the settings it does not include, since their engine
   * settings may refer to the abandoned preset's images. The library keeps the preset.
   */
  function abandonPreset(id: string) {
    const staged = current();
    const slots = { ...staged.slots };
    for (const slot of brushSlots) {
      if (slots[slot].preset === id) {
        slots[slot] = defaultSlot(slot, slots[slot].brush, options.library.find);
      }
    }

    setState({ ...staged, slots });
  }

  /**
   * Merges changed settings into the active brush, remembering them as changes of its preset. While the eraser erases
   * with the brush, a size change resizes the eraser and other changes edit the brush: each field goes to the slot that
   * owns it (`ownerOf`), or, with `into`, every field to that slot, as a pending write made under an owner in that slot
   * is published.
   *
   * Every field `patch` sets but the stroke's members is recorded as written by `writer` (default `board`) even where
   * it keeps its value, so a size set back to the brush's own overrides a size the studio is still uploading. The
   * stroke is set whole, so only the members it changes are recorded, unless `assigns` names them: the fields a
   * command assigns whatever their values. Fields named by `published` are a pending write published with its own
   * version and are not recorded again; so are the colors `patch` sets.
   */
  function updateBrush(
    patch: Partial<Brush>,
    {
      writer,
      published = [],
      into,
      assigns = []
    }: {
      writer?: BrushWriter;
      published?: readonly BrushFieldPath[];
      into?: BrushSlot;
      assigns?: readonly BrushFieldPath[];
    } = {}
  ) {
    const { color, backgroundColor, ...settings } = patch;
    const staged = current();
    let tools: ToolState = {
      ...staged,
      colors: { color: color ?? staged.colors.color, backgroundColor: backgroundColor ?? staged.colors.backgroundColor }
    };
    const slotOf = (path: BrushFieldPath) => into ?? ownerOf(staged, path).slot;
    const { size, ...rest } = settings;
    const parts = new Map<BrushSlot, Partial<Brush>>([[into ?? presetSlot(staged), rest]]);
    if (size !== undefined) {
      parts.set(slotOf('size'), { ...parts.get(slotOf('size')), size });
    }

    const written: Partial<Record<BrushSlot, BrushFieldPath[]>> = {};
    const held: Partial<Record<BrushSlot, BrushFieldPath[]>> = {};
    for (const path of published) {
      (held[slotOf(path)] ??= []).push(path);
    }

    for (const path of brushFieldPaths) {
      const named = (!path.startsWith('stroke.') && path in settings) || assigns.includes(path);
      if (named && !published.includes(path)) {
        (written[slotOf(path)] ??= []).push(path);
      }
    }

    for (const [slot, part] of parts) {
      const brush = { ...tools.slots[slot].brush, ...part };
      // The eraser erasing with the brush keeps only its size: its preset is not what it draws with.
      tools =
        slot === 'eraser' && erasesWithBrush(tools)
          ? { ...tools, slots: { ...tools.slots, eraser: { ...tools.slots.eraser, brush } } }
          : remember(tools, slot, brush);
    }

    setState(tools, {
      written,
      published: held,
      writer,
      assigns: [
        ...(color === undefined ? [] : (['tools.color'] as const)),
        ...(backgroundColor === undefined ? [] : (['tools.backgroundColor'] as const))
      ]
    });
  }

  /** Who owns the field `path` of `current`'s brush; see the tools' `owner`. */
  function ownerOf(current: ToolState, path: BrushFieldPath): FieldOwner {
    const slot =
      path === 'size' && current.slot === 'eraser' && erasesWithBrush(current) ? 'eraser' : presetSlot(current);
    return { slot, preset: ledgerId(current, slot, path) };
  }

  /** The id the ledger records the field `path` of `slot`'s brush under in `current`; see {@link FieldOwner}. */
  function ledgerId(current: ToolState, slot: BrushSlot, path: BrushFieldPath) {
    return path === 'size' && current.sharedSize ? sharedSizeOwner(slot) : current.slots[slot].preset;
  }

  /** Replaces the brush of `slot` in `tools` and records how it differs from the slot's preset. */
  function remember(tools: ToolState, slot: BrushSlot, next: Brush): ToolState {
    const id = tools.slots[slot].preset;
    const preset = options.library.find(id);
    const slots = { ...tools.slots, [slot]: { ...tools.slots[slot], preset: id, brush: next } };
    if (!preset) {
      return { ...tools, slots };
    }

    const others = without(tools.changes, preset.id);
    const changed = presetChanges(preset, { ...next, ...tools.colors }, sizeKeys(tools));
    const changes = Object.keys(changed).length > 0 ? { ...others, [preset.id]: changed } : others;
    return { ...tools, slots, changes };
  }

  /**
   * The remembered changes of `preset` merged from `ours` and `theirs`, an asynchronous result of `version`, both its
   * remembered changes in `staged`'s terms; `undefined` without any. Each of Paint's fields `taken` names comes from
   * `theirs`, every other from `ours`. The keys the ledger does not version under the preset follow the fields that
   * hold them: the engine (a ribbon's nib) the preset's `document`, the colors the tools' own colors; each comes from
   * `theirs` unless a write since `version` overtook that field. While sizes are shared a preset's size is no change of
   * it, but the size it remembers from before stays, from the side that wins the size.
   */
  function mergeChanges(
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
   * Merges the stored state in after loading the presets it uses, and then starts saving every change. The restore is
   * an asynchronous result dispatched at setup: field by field, it loses to every write made since (see `adopt`). Its
   * document edits are merged field by field too and resolved as merged; a write landing while they resolve merges
   * them again.
   */
  async function restore() {
    const at = writes.dispatch('restore');
    const { restored, texts } = await readBrushTools(options);

    /** A failed resolution is cached too, so it cannot trigger another round. */
    const resolved = new Map<string, DocumentEdit | undefined>();
    for (;;) {
      const drafts = mergedDrafts(texts, at);
      const pending = new Map<string, Promise<void>>();
      for (const [id, { text }] of drafts) {
        if (!resolved.has(text) && !pending.has(text)) {
          pending.set(text, resolveStoredDraft(options, id, text).then((edit) => {
            resolved.set(text, edit);
          }));
        }
      }

      if (pending.size) {
        await Promise.all(pending.values());
        continue;
      }

      // The last check and the adoption are one step: no write lands between them.
      persisting = true;
      const edits = new Map<string, { edit: DocumentEdit; taken: BrushField[] }>();
      for (const [id, { text, taken }] of drafts) {
        const edit = resolved.get(text);
        if (edit) {
          edits.set(id, { edit, taken });
        }
      }

      // A changed state is saved as it lands; otherwise the merge is saved now.
      if (!restored || !adopt(restored, edits, at)) {
        persist(current());
      }

      return;
    }
  }

  /**
   * Each stored document edit of `texts` merged field by field, last writer wins against `at`, the restore's version,
   * over the preset's document as the tools have it now: its accepted edit, its saved document, or a round preset's own;
   * with the fields the stored edit takes. A stored edit whose every field was written since is left out.
   */
  function mergedDrafts(texts: Readonly<Record<string, string>>, at: BrushVersion) {
    const merged = new Map<string, { text: string; taken: BrushField[] }>();
    for (const [id, text] of Object.entries(texts)) {
      const preset = options.library.find(id);
      if (!preset) {
        continue;
      }

      try {
        const ours = documentEdit(id)?.abrDocument ?? preset.abrDocument ?? roundDocumentText(preset, presetBrush(id));
        const changes = documentChanges(ours, text);
        const taken = [...changes.keys()].filter((field) => !writes.overtakes(id, field, at));
        if (taken.length) {
          const kept = taken.length === changes.size;
          merged.set(id, {
            text: kept ? text : putDocumentFields(ours, new Map(taken.map((field) => [field, changes.get(field)]))),
            taken
          });
        }
      } catch (error) {
        options.onError?.('Could not restore brush edits: ' + String(error));
      }
    }

    return merged;
  }

  /** The brush of preset `id` as the tools have it now: a slot's using it, or its saved settings with its changes. */
  function presetBrush(id: string): Brush {
    const staged = current();
    const slot = brushSlots.find((name) => staged.slots[name].preset === id);
    return slot
      ? { ...staged.slots[slot].brush, ...staged.colors }
      : applyPreset(staged.slots.brush.brush, options.library.find(id)!, staged.changes[id]);
  }

  /**
   * Merges `restored`, a stored tool state, and `edits`, its merged and resolved document edits with the fields each
   * takes, into the tools as last writer wins against `at`, the restore's version. Returns whether the tool state
   * changed. Field by field, each takes the stored value unless written since `at`:
   *
   * - the tools' own fields: the tool, the slot, the eraser mode, shared sizes, each color, each slot's preset;
   * - every brush field of every preset, the slots' and the others' alike: a slot's brush takes them for its preset,
   *   which the merge chose, and a preset no slot uses keeps them as its remembered changes;
   * - every field of a stored document edit (see `mergedDrafts`).
   */
  function adopt(
    { state: restored, published }: RestoredTools,
    edits: ReadonlyMap<string, { edit: DocumentEdit; taken: BrushField[] }>,
    at: BrushVersion
  ) {
    for (const [id, { edit, taken }] of edits) {
      // A stored edit some of whose fields were written since is not the edit to take.
      if (writes.merge(id, taken, at).length === taken.length) {
        editDocument(id, edit, 'restore', { merged: true });
      }
    }

    for (const slot of brushSlots) {
      const entry = restored.slots[slot];
      const draft = documentEdit(entry.preset);
      if (draft?.engine?.id === 'abr' && entry.brush.engine?.id !== 'abr') {
        // An ABR edit of a round preset: the slot's own settings, as last published, are the brush; the stored
        // round document predates the edit.
        entry.brush = { ...(published[slot] ?? entry.brush), tool: entry.brush.tool, engine: draft.engine };
      } else if (draft) {
        entry.brush.engine = draft.engine;
      }
    }

    const staged = current();
    const taken = new Set(writes.merge('', toolFields, at));
    const take = <T>(field: ToolField, ours: T, theirs: T) => (taken.has(field) ? theirs : ours);
    /** The brush fields of each preset the restore takes, merged once per preset. */
    const takenFields = new Map<string, Set<BrushField>>();
    const takes = (id: string, path: BrushFieldPath) => {
      if (!takenFields.has(id)) {
        takenFields.set(id, new Set(writes.merge(id, brushFieldPaths, at)));
      }

      return takenFields.get(id)!.has(path);
    };
    /** The brush `base` with each brush field of preset `id`, from whichever side wins it; `slot` holds the preset. */
    const mergeFields = (id: string, base: Brush, slot?: BrushSlot) => {
      const brush = { ...base };
      for (const path of brushFieldPaths) {
        const value = presetValue(takes(id, path) ? restored : staged, id, path, slot);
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
      const preset = options.library.find(id);
      if (!preset) {
        // Not loaded, so not written since: its stored changes come back as they are.
        merged.changes[id] = (restored.changes[id] ?? staged.changes[id])!;
        continue;
      }

      const fields = new Set(brushFieldPaths.filter((path) => takes(id, path)));
      const changes = mergeChanges(preset, merged, staged.changes[id], restored.changes[id], fields, at);
      if (changes) {
        merged.changes[id] = changes;
      }
    }

    if (JSON.stringify(merged) === JSON.stringify(staged)) {
      return false;
    }

    setState(merged, { merged: true });
    return true;
  }

  /**
   * The value of the field `path` of preset `id` in `state`: in the brush of `slot` or another slot using the preset,
   * else in its remembered changes, else in its saved settings; `undefined` where none has it.
   */
  function presetValue(state: ToolState, id: string, path: BrushFieldPath, slot?: BrushSlot) {
    const holder =
      slot && state.slots[slot].preset === id ? slot : brushSlots.find((name) => state.slots[name].preset === id);
    if (holder) {
      return brushField(state.slots[holder].brush, path);
    }

    const changed = state.changes[id] && brushField(state.changes[id], path);
    return changed !== undefined ? changed : brushField(options.library.find(id)?.settings ?? {}, path);
  }

  function persist(value: ToolState) {
    const edits = store.peek((s) => s.edits);
    options.storage?.writeState(storedBrushTools(value, edits, options.library.find));
  }
}

/** The erasing version of a round brush: the same tip, erasing with `tool: 'eraser'`. */
export function clearRoundBrush(brush: Brush): Brush {
  return { ...brush, tool: 'eraser' };
}

/** `record` without the entry `key`. */
function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const rest = { ...record };
  delete rest[key];
  return rest;
}

import type { AbrBrushSettings } from '@app-game/abr-paint/engine';
import type { BrushResource } from '@app-game/abr-paint/resources';
import { defaultBrush, type Brush } from '@app-game/paint-core/brush';
import { brushSchema, parseDocument } from '@app-game/paint-core/paintbrush/document';
import { normalizeStrokeSettings } from '@app-game/paint-core/strokeSettings';
import type { Result } from 'neverthrow';
import { createEffect, createMemo, getObserver } from 'solid-js';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import type { PaintError } from '../../shared/errors';
import {
  applyPreset,
  defaultPresetGroups,
  hostExtension,
  hostSettings,
  legacySampledId,
  loadAbrConversion,
  maxBrushSize,
  nativePresetText,
  patchAbrValues,
  presetChanges,
  presetSettings,
  readNativePreset,
  syncAbrPreset,
  type BrushLibrary,
  type BrushPreset,
  type BrushStorage,
  type PresetGroup
} from '../brush-library';
import {
  brushField,
  brushFieldPaths,
  changedBrushFields,
  createBrushFieldWrites,
  putBrushField,
  type BrushFieldPath,
  type BrushVersion,
  type BrushWriter
} from './brushFieldWrites';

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
 * With `storage`, the tool state is restored after loading the presets it uses, and only those, and saved after every
 * change. The restore is merged field by field, last writer wins (see `createBrushFieldWrites`): it is an asynchronous
 * result dispatched at setup, so every field the user writes before it lands keeps the user's value and only the others
 * take the stored one. Must be created within a Solid owner.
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
  // Solid 2.0.0-rc.13 gives a lazy memo that first reads a store key no one tracks yet the key's staged value, not the
  // published one; an eager memo tracking the key keeps every reader on the published value.
  const selection = createMemo(() => store.state.selection);
  const edits = createMemo(() => store.state.edits);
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
      setState({ ...staged, tool: next, slot: next === 'brush' || next === 'eraser' ? next : staged.slot });
    },
    /** The eraser's settings with the current colors, for the pen's eraser end. */
    eraser(): Brush {
      return toolBrush(current(), 'eraser');
    },
    updateBrush,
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
    /** Puts back `edit`, as `documentEdit` gave it, or no edit at all. */
    restoreDocumentEdit(id: string, edit: DocumentEdit | undefined) {
      editDocument(id, edit, 'studio');
    },
    /** The images of the preset `id`'s accepted document edit, if any. */
    editedResources: (id: string) => documentEdit(id)?.resources,
    /**
     * Makes `slot` use the preset with `id`, restoring its remembered changes, and activates that tool. Choosing a
     * preset for the eraser switches it to its `preset` mode. The preset's images must already be resident in the
     * engine. Unknown ids are ignored.
     */
    selectPreset(id: string, slot: BrushSlot) {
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
      setState({
        ...staged,
        tool: slot,
        slot,
        eraserMode: slot === 'eraser' ? 'preset' : staged.eraserMode,
        colors: preset.settings.color === undefined ? staged.colors : colors,
        slots: { ...staged.slots, [slot]: { preset: id, brush: next } }
      });
    },
    /** Erases with the brush, or with the eraser's own preset. */
    setEraserMode(mode: EraserMode) {
      setState({ ...current(), eraserMode: mode });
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

      editDocument(id, undefined, 'board');
      const staged = current();
      const changes = without(staged.changes, id);
      const slots = { ...staged.slots };
      for (const slot of brushSlots) {
        if (slots[slot].preset === id) {
          slots[slot] = { preset: id, brush: applyPreset(slots[slot].brush, preset, {}, sizeKeys(staged)) };
        }
      }

      setState({ ...staged, changes, slots }, { invalidate: id });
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
     */
    async savePresetAsStored(
      name: string,
      groups: readonly PresetGroup[] = defaultPresetGroups
    ): Promise<Result<BrushPreset, PaintError>> {
      const copy = copyOfActive(name, groups);
      const added = await options.library.addStored(copy.preset, copy.resources);
      return added.map((preset) => selectCopy(copy, preset));
    },
    /** The settings of `id` changed on the fly as remembered, apart from its document edit; see `restoreChanges`. */
    rememberedChanges: (id: string): Partial<Brush> | undefined => current().changes[id],
    /**
     * Puts back the remembered changes of `id`, as `rememberedChanges` gave them, or none: choosing the preset again
     * applies them. For a preset no tool uses, as the source of a copy just saved; a tool using it keeps its brush.
     */
    restoreChanges(id: string, changes: Partial<Brush> | undefined) {
      const staged = current();
      setState({ ...staged, changes: changes ? { ...staged.changes, [id]: changes } : without(staged.changes, id) });
    },
    /** Deletes a user preset, its changes and its writes; tools using it stop using it, see `abandonPreset`. */
    deletePreset(id: string) {
      editDocument(id, undefined, 'board');
      writes.forget(id);
      options.library.remove(id);
      abandonPreset(id);
      const staged = current();
      setState({ ...staged, changes: without(staged.changes, id) });
    },
    abandonPreset,
    /** Shares one size per tool between its presets, or lets every preset keep its own size. */
    setSharedSize(shared: boolean) {
      setState({ ...current(), sharedSize: shared });
    },
    /** Exchanges the foreground and background colors. */
    swapColors() {
      const staged = current();
      setState({
        ...staged,
        colors: { color: staged.colors.backgroundColor, backgroundColor: staged.colors.color }
      });
    },
    resetColors() {
      setState({ ...current(), colors: { color: '#000000', backgroundColor: '#ffffff' } });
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
     * colors. The snapshot's presets must still be resident in the engine; see `createPresetUploads`.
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

  /** Makes the slot `copy` was saved from use `added`, the preset saved from it, with the brush it was saved with. */
  function selectCopy(copy: ReturnType<typeof copyOfActive>, added: BrushPreset) {
    const staged = current();
    setState({
      ...staged,
      eraserMode: copy.slot === 'eraser' ? 'preset' : staged.eraserMode,
      slots: {
        ...staged.slots,
        [copy.slot]: { preset: added.id, brush: { ...copy.brush, engine: added.settings.engine } }
      }
    });
    return added;
  }

  /**
   * Stages `next`: a change of the selected preset, or the selected preset named by `invalidate`, starts a new
   * selection generation; otherwise the fields of the brush it changes, and those named by `written` even where they
   * keep their value, are recorded as written by `writer` (default `board`), but for those named by `published`, which
   * a pending write publishes with its own version. The tools' own fields it changes are recorded too. With `merged`,
   * a result already merged into the ledger (the restore), nothing is recorded.
   */
  function setState(
    next: ToolState,
    options: {
      written?: readonly BrushFieldPath[];
      published?: readonly BrushFieldPath[];
      invalidate?: string;
      writer?: BrushWriter;
      merged?: boolean;
    } = {}
  ) {
    const before = currentBrush();
    const { previous, slotted, reselected } = store.transact((draft) => {
      const previous = draft.tools;
      const slotted = documentSlots(next, previous, draft.edits);
      const preset = selectedPreset(slotted);
      const reselected = preset !== draft.selection.preset || preset === options.invalidate;
      if (reselected) {
        draft.selection = { preset, generation: draft.selection.generation + 1 };
      }

      draft.tools = slotted;
      return { previous, slotted, reselected };
    });
    if (options.merged) {
      return;
    }

    const writer = options.writer ?? 'board';
    writes.write('', changedToolFields(previous, slotted), writer);
    if (!reselected) {
      const changed = changedBrushFields(before, toolBrush(slotted, slotted.slot));
      const published = new Set(options.published);
      const fields = new Set([...changed, ...(options.written ?? [])].filter((path) => !published.has(path)));
      writes.write(selectedPreset(slotted), fields, writer);
    }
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
        const base = validEdit(edits, entry.preset)?.abrDocument ?? entry.sampledDocument ?? preset?.abrDocument;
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
   * Sets or removes the document edit of `id`, recording it as the preset's `document` field written by `writer`, or,
   * with `merged`, as a result already merged into the ledger. Drops the edits whose saved document has changed since.
   */
  function editDocument(id: string, edit: DocumentEdit | undefined, writer: BrushWriter, merged = false) {
    store.transact((draft) => {
      const edits: Record<string, DocumentEdit> = Object.create(null);
      for (const [key, value] of Object.entries(draft.edits)) {
        if (key !== id && validEdit(draft.edits, key) === value) {
          edits[key] = value;
        }
      }

      if (edit) {
        edits[id] = edit;
      }

      draft.edits = edits;
    });
    if (!merged) {
      writes.write(id, ['document'], writer);
    }
  }

  /**
   * The accepted document edit of `id`, if it still edits the preset's saved document: as staged for commands, as
   * published in tracking scopes.
   */
  function documentEdit(id: string) {
    return validEdit(getObserver() ? edits() : store.peek((s) => s.edits), id);
  }

  /** The edit of `id` among `edits`, unless the saved document it was made over has changed since. */
  function validEdit(edits: Readonly<Record<string, DocumentEdit>>, id: string) {
    const edit = Object.hasOwn(edits, id) ? edits[id] : undefined;
    return edit && edit.base === options.library.find(id)?.abrDocument ? edit : undefined;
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
   * with the brush, a size change resizes the eraser and other changes edit the brush.
   *
   * Every field `patch` sets but the stroke's members is recorded as written by `writer` (default `board`) even where
   * it keeps its value, so a size set back to the brush's own overrides a size the studio is still uploading. The
   * stroke is set whole, so only the members it changes are recorded. Fields named by `published` are a pending write
   * published with its own version and are not recorded again.
   */
  function updateBrush(
    patch: Partial<Brush>,
    { writer, published }: { writer?: BrushWriter; published?: readonly BrushFieldPath[] } = {}
  ) {
    const { color, backgroundColor, ...settings } = patch;
    const staged = current();
    const colors = {
      color: color ?? staged.colors.color,
      backgroundColor: backgroundColor ?? staged.colors.backgroundColor
    };
    const written = brushFieldPaths.filter(
      (path) => !path.startsWith('stroke.') && path in settings && !published?.includes(path)
    );
    if (presetSlot(staged) === staged.slot) {
      setState(remember({ ...staged, colors }, staged.slot, { ...staged.slots[staged.slot].brush, ...settings }), {
        written,
        published,
        writer
      });
      return;
    }

    const { size, ...brushSettings } = settings;
    const eraser = {
      ...staged.slots.eraser,
      brush: { ...staged.slots.eraser.brush, size: size ?? staged.slots.eraser.brush.size }
    };
    const resized = { ...staged, colors, slots: { ...staged.slots, eraser } };
    setState(remember(resized, 'brush', { ...resized.slots.brush.brush, ...brushSettings }), {
      written,
      published,
      writer
    });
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
   * Merges the stored state in after loading the presets it uses, and then starts saving every change. The restore is
   * an asynchronous result dispatched at setup (`at`): field by field, it loses to every write made since (see
   * `adopt`).
   */
  async function restore() {
    const at = writes.at(writes.now(), 'restore');
    const stored = await options.storage?.readState();
    await Promise.all(storedPresetIds(stored).map((id) => options.library.load(id)));
    const drafts: Record<string, DocumentEdit> = {};
    const storedDrafts = isRecord(stored) && isRecord(stored.documentEdits) ? stored.documentEdits : {};
    for (const [id, draft] of Object.entries(storedDrafts)) {
      if (!options.library.assets || !isRecord(draft) || typeof draft.abrDocument !== 'string') {
        continue;
      }
      try {
        const preset = await options.library.load(id);
        if (!preset || draft.base !== preset.abrDocument) {
          continue;
        }
        const images = await options.library.assets(preset);
        if (images.isErr()) {
          throw new Error(images.error.message);
        }
        const { resolveDraft } = await loadAbrConversion();
        const { engine, resources } = await resolveDraft(draft.abrDocument, images.value);
        drafts[id] = { base: preset.abrDocument, abrDocument: draft.abrDocument, engine, resources };
      } catch (error) {
        options.onError?.('Could not restore brush edits: ' + String(error));
      }
    }

    const restored = restoredState(stored, options.library.find, options.onError);
    for (const slot of restored ? brushSlots : []) {
      await restoreSampledSlot(restored!.slots[slot], slot, stored);
    }

    persisting = true;
    // A changed state is saved as it lands; otherwise the merge is saved now.
    if (!restored || !adopt(restored, drafts, stored, at)) {
      persist(current());
    }
  }

  /**
   * Merges `restored`, a stored tool state, and `drafts`, its resolved document edits, into the tools as last writer
   * wins against `at`, the restore's version. Returns whether the tool state changed.
   *
   * - A draft is taken unless its preset's document, or any field of it, was written since `at`.
   * - The tools' own fields (tool, slot, eraser mode, shared size, each color, each slot's preset) are taken one by one
   *   unless written since.
   * - A slot whose preset is taken comes back whole. A slot that keeps its preset takes the stored values of the
   *   preset's fields not written since and keeps the others.
   * - Another preset's remembered changes come back unless that preset was written since.
   */
  function adopt(restored: ToolState, drafts: Record<string, DocumentEdit>, stored: unknown, at: BrushVersion) {
    for (const [id, draft] of Object.entries(drafts)) {
      const edited = writes.since(id, at).some((field) => field === 'document' || field.startsWith('/'));
      if (!edited && writes.merge(id, ['document'], at).length) {
        editDocument(id, draft, 'restore', true);
      }
    }

    for (const slot of brushSlots) {
      const entry = restored.slots[slot];
      const draft = documentEdit(entry.preset);
      if (draft?.engine?.id === 'abr' && entry.brush.engine?.id !== 'abr') {
        // An ABR edit of a round preset: the slot's own settings, as last published, are the brush; the stored
        // round document predates the edit.
        entry.brush = { ...storedSlotBrush(stored, slot, entry.brush), engine: draft.engine };
      } else if (draft) {
        entry.brush.engine = draft.engine;
      }
    }

    const staged = current();
    const taken = new Set(writes.merge('', toolFields, at));
    const take = <T>(field: ToolField, ours: T, theirs: T) => (taken.has(field) ? theirs : ours);
    let merged: ToolState = {
      ...staged,
      tool: take('tools.tool', staged.tool, restored.tool),
      slot: take('tools.slot', staged.slot, restored.slot),
      eraserMode: take('tools.eraserMode', staged.eraserMode, restored.eraserMode),
      sharedSize: take('tools.sharedSize', staged.sharedSize, restored.sharedSize),
      colors: {
        color: take('tools.color', staged.colors.color, restored.colors.color),
        backgroundColor: take('tools.backgroundColor', staged.colors.backgroundColor, restored.colors.backgroundColor)
      },
      changes: { ...staged.changes }
    };
    const slotPresets = new Set<string>();
    const kept: BrushSlot[] = [];
    for (const slot of brushSlots) {
      const ours = staged.slots[slot];
      const theirs = restored.slots[slot];
      if (ours.preset !== theirs.preset && taken.has(`tools.${slot}.preset`)) {
        merged.slots = { ...merged.slots, [slot]: theirs };
      } else if (ours.preset === theirs.preset) {
        const fields = new Set(writes.merge(ours.preset, brushFieldPaths, at));
        const brush = { ...ours.brush, engine: theirs.brush.engine };
        for (const path of fields) {
          putBrushField(brush, ours.brush, path as BrushFieldPath, brushField(theirs.brush, path as BrushFieldPath));
        }

        merged.slots = { ...merged.slots, [slot]: { ...theirs, brush } };
        kept.push(slot);
      }

      slotPresets.add(merged.slots[slot].preset);
    }

    for (const [id, changes] of Object.entries(restored.changes)) {
      if (!slotPresets.has(id) && !writes.since(id, at).length) {
        merged.changes[id] = changes;
      }
    }

    for (const slot of brushSlots) {
      const id = merged.slots[slot].preset;
      if (!kept.includes(slot) && Object.hasOwn(restored.changes, id)) {
        merged.changes[id] = restored.changes[id]!;
      }
    }

    for (const slot of kept) {
      merged = remember(merged, slot, merged.slots[slot].brush);
    }

    if (JSON.stringify(merged) === JSON.stringify(staged)) {
      return false;
    }

    setState(merged, { merged: true });
    return true;
  }

  /** Builds a sampled slot from its own settings and the selected preset's durable coverage. */
  async function restoreSampledSlot(entry: ToolState['slots'][BrushSlot], slot: BrushSlot, stored: unknown) {
    const old = isRecord(stored) && isRecord(stored.slots) ? stored.slots[slot] : undefined;
    if (
      isRecord(old) &&
      isRecord(old.brush) &&
      isRecord(old.brush.engine) &&
      old.brush.engine.id === legacySampledId &&
      entry.brush.engine?.id === 'abr' &&
      options.library.assets
    ) {
      entry.legacyBrush = old.brush;
      try {
        const preset = options.library.find(entry.preset)!;
        const base = parseDocument(preset.abrDocument!, brushSchema);
        const legacy = { ...restoredBrush(old.brush), engine: old.brush.engine as Brush['engine'] };
        const text =
          typeof old.sampledDocument === 'string'
            ? old.sampledDocument
            : nativePresetText({ ...preset, settings: legacy }, base.resources);
        const doc = parseDocument(text, brushSchema);
        if (doc.id !== entry.preset || doc.definition.tips[doc.definition.sequence.tips[0]!]!.kind !== 'sampled') {
          throw new Error('Expected a sampled slot document for ' + entry.preset);
        }
        const images = await options.library.assets(preset);
        if (images.isErr()) {
          throw new Error(images.error.message);
        }
        const { resolveAbrText } = await loadAbrConversion();
        const { engine } = await resolveAbrText(text, images.value);
        const ext = doc.definition.extensions?.[hostExtension];
        entry.brush = { ...entry.brush, ...(ext && hostSettings.parse(ext.value)), engine };
        entry.sampledDocument = text;
      } catch (cause) {
        options.onError?.('Could not convert ' + slot + ' slot: ' + String(cause));
      }
    }
  }

  /** Draft documents survive reopening the studio. Their GPU masks regenerate from shared assets. */
  function persist(value: ToolState) {
    const edits = store.peek((s) => s.edits);
    const valid = Object.keys(edits).flatMap((id) => {
      const edit = validEdit(edits, id);
      return edit ? [[id, { base: edit.base, abrDocument: edit.abrDocument }] as const] : [];
    });
    const documents = Object.fromEntries(valid);
    const slots = Object.fromEntries(
      brushSlots.map((slot) => {
        const { legacyBrush, ...entry } = value.slots[slot];
        return [slot, { ...entry, brush: legacyBrush ?? entry.brush }];
      })
    );
    options.storage?.writeState({ ...value, slots, ...(valid.length && { documentEdits: documents }) });
  }
}

/** An accepted edit of a preset's document; see `setDocumentEdit`. `base` is the saved document it edits. */
type DocumentEdit = {
  base: string | undefined;
  engine: Brush['engine'];
  abrDocument: string;
  resources: readonly BrushResource[];
};

/** The erasing version of a round brush: the same tip, erasing with `tool: 'eraser'`. */
export function clearRoundBrush(brush: Brush): Brush {
  return { ...brush, tool: 'eraser' };
}

/** Canvas tools. `brush` and `eraser` also name the round brush's own `tool`. */
export type PaintTool = Brush['tool'] | 'lasso' | 'fill' | 'gradient' | 'local-undo';

/** Tools that paint with a brush preset. */
export type BrushSlot = Brush['tool'];

/** How the eraser erases: with the brush, through its engine's Clear, or with its own preset. */
export type EraserMode = 'clear' | 'preset';

/** The tool state at one moment, opaque to callers but for the presets each brush tool uses. */
export type ToolSnapshot = { readonly slots: Readonly<Record<BrushSlot, { readonly preset: string }>> };

/** The preset the brush tools paint with and its selection generation; see the tools' `selection`. */
export type BrushSelection = { readonly preset: string; readonly generation: number };

const brushSlots: readonly BrushSlot[] = ['brush', 'eraser'];

/** Presets of a fresh editor, and of a tool whose preset was deleted. */
const defaultPresets: Record<BrushSlot, string> = {
  brush: 'builtin:soft-round',
  eraser: 'builtin:eraser'
};

/** The tools' own fields, versioned in the write ledger under the preset id `''`; see `changedToolFields`. */
const toolFields = [
  'tools.tool',
  'tools.slot',
  'tools.eraserMode',
  'tools.sharedSize',
  'tools.color',
  'tools.backgroundColor',
  'tools.brush.preset',
  'tools.eraser.preset'
] as const;

/** One of {@link toolFields}. */
type ToolField = (typeof toolFields)[number];

/** The tools' own fields whose values differ between `before` and `after`. */
function changedToolFields(before: ToolState, after: ToolState): ToolField[] {
  const value = (state: ToolState, field: ToolField) => {
    const key = field.split('.')[1]!;
    if (key === 'brush' || key === 'eraser') {
      return state.slots[key].preset;
    }

    if (key === 'color' || key === 'backgroundColor') {
      return state.colors[key];
    }

    return state[key as 'tool' | 'slot' | 'eraserMode' | 'sharedSize'];
  };
  return toolFields.filter((field) => value(before, field) !== value(after, field));
}

/** Brush tool state; stored as is, so changes to its shape need `restoredState` to accept older versions. */
type ToolState = {
  version: 2;
  tool: PaintTool;
  /** The brush tool whose brush the next stroke uses: the active tool, or the last brush tool while lassoing. */
  slot: BrushSlot;
  /** Each brush tool's preset and current brush; the brush's colors are unused, see `colors`. */
  slots: Record<
    BrushSlot,
    {
      preset: string;
      brush: Brush;
      nativeDocument?: string;
      sampledDocument?: string;
      legacyBrush?: Record<string, unknown>;
    }
  >;
  eraserMode: EraserMode;
  /** Settings changed on the fly, by preset id. */
  changes: Record<string, Partial<Brush>>;
  colors: { color: string; backgroundColor: string };
  sharedSize: boolean;
};

function initialState(): ToolState {
  const brush = { ...defaultBrush(), backgroundColor: '#ffffff' };
  return {
    version: 2,
    tool: 'brush',
    slot: 'brush',
    slots: {
      brush: { preset: defaultPresets.brush, brush },
      eraser: { preset: defaultPresets.eraser, brush: { ...brush, tool: 'eraser' } }
    },
    eraserMode: 'clear',
    changes: {},
    colors: { color: brush.color, backgroundColor: brush.backgroundColor },
    sharedSize: false
  };
}

/** Keys a preset does not change: the size, while sizes are shared. */
function sizeKeys(state: Pick<ToolState, 'sharedSize'>): (keyof Brush)[] {
  return state.sharedSize ? ['size'] : [];
}

/** `slot` back on its built-in default preset, keeping the settings the preset does not include. */
function defaultSlot(
  slot: BrushSlot,
  brush: Brush,
  find: (id: string) => BrushPreset | undefined
): ToolState['slots'][BrushSlot] {
  return { preset: defaultPresets[slot], brush: applyPreset(brush, find(defaultPresets[slot])!) };
}

/** Presets used by the tools of a stored state, to load before validating it. */
function storedPresetIds(stored: unknown): string[] {
  if (!isRecord(stored) || !isRecord(stored.slots)) {
    return [];
  }

  const slots = stored.slots;
  return brushSlots.flatMap((slot) => {
    const entry = slots[slot];
    return isRecord(entry) && typeof entry.preset === 'string' ? [entry.preset] : [];
  });
}

/**
 * Validates a stored tool state against the current brush shape and library. Brushes gain settings added since they
 * were stored; a tool whose preset no longer exists returns to its default preset, since its engine settings may
 * refer to resources that are gone. Changes of other presets are kept without checking them, since those presets are
 * not loaded yet.
 */
function restoredState(
  stored: unknown,
  find: (id: string) => BrushPreset | undefined,
  onError?: (message: string) => void
): ToolState | undefined {
  if (!isRecord(stored) || stored.version !== 2 || !isRecord(stored.slots) || !isRecord(stored.colors)) {
    return undefined;
  }

  const fallback = initialState();
  const slots = { ...fallback.slots };
  for (const slot of brushSlots) {
    const entry = stored.slots[slot];
    if (!isRecord(entry) || !isRecord(entry.brush)) {
      continue;
    }

    const preset = typeof entry.preset === 'string' ? find(entry.preset) : undefined;
    const brush = restoredBrush(entry.brush);
    slots[slot] = preset
      ? {
          preset: preset.id,
          brush: { ...brush, engine: preset.settings.engine, tool: preset.settings.tool ?? 'brush' }
        }
      : defaultSlot(slot, brush, find);
    if (
      preset &&
      (!preset.settings.engine || ['round', 'ribbon'].includes(preset.settings.engine.id)) &&
      typeof entry.nativeDocument === 'string'
    ) {
      try {
        const resolved = readNativePreset(preset, entry.nativeDocument);
        slots[slot].brush = {
          ...slots[slot].brush,
          ...resolved.settings,
          engine:
            preset.settings.engine?.id === 'ribbon' && resolved.settings.engine?.id === 'ribbon'
              ? resolved.settings.engine
              : preset.settings.engine,
          tool: preset.settings.tool ?? 'brush'
        };
      } catch (cause) {
        onError?.('Could not restore ' + slot + ' slot: ' + String(cause));
      }
    }
  }

  const tool =
    brushSlots.includes(stored.tool as BrushSlot) ||
    ['lasso', 'fill', 'gradient', 'local-undo'].includes(stored.tool as string)
      ? (stored.tool as PaintTool)
      : 'brush';
  const slot = brushSlots.includes(stored.slot as BrushSlot) ? (stored.slot as BrushSlot) : 'brush';
  const changes: ToolState['changes'] = Object.create(null);
  for (const [id, patch] of Object.entries(isRecord(stored.changes) ? stored.changes : {})) {
    if (isRecord(patch)) {
      changes[id] = isRecord(patch.stroke)
        ? { ...patch, stroke: normalizeStrokeSettings({ ...fallback.slots.brush.brush.stroke, ...patch.stroke }) }
        : patch;
    }
  }

  return {
    version: 2,
    tool,
    slot,
    slots,
    eraserMode: stored.eraserMode === 'preset' ? 'preset' : 'clear',
    changes,
    colors: {
      color: typeof stored.colors.color === 'string' ? stored.colors.color : fallback.colors.color,
      backgroundColor:
        typeof stored.colors.backgroundColor === 'string'
          ? stored.colors.backgroundColor
          : fallback.colors.backgroundColor
    },
    sharedSize: stored.sharedSize === true
  };
}

/** The brush stored for `slot`, read as `restoredBrush` reads it, with the tool of `restored`, the slot's brush. */
function storedSlotBrush(stored: unknown, slot: BrushSlot, restored: Brush): Brush {
  const entry = isRecord(stored) && isRecord(stored.slots) ? stored.slots[slot] : undefined;
  if (!isRecord(entry) || !isRecord(entry.brush)) {
    return restored;
  }

  return { ...restoredBrush(entry.brush), tool: restored.tool };
}

/** A stored brush with current defaults for missing or mistyped settings. */
function restoredBrush(stored: Record<string, unknown>): Brush {
  const brush = defaultBrush();
  for (const key of Object.keys(brush) as (keyof Brush)[]) {
    const value = stored[key];
    if (
      key !== 'stroke' &&
      typeof value === typeof brush[key] &&
      (typeof value !== 'number' || Number.isFinite(value))
    ) {
      Object.assign(brush, { [key]: value });
    }
  }

  brush.stroke = normalizeStrokeSettings({ ...brush.stroke, ...(isRecord(stored.stroke) ? stored.stroke : {}) });
  brush.size = Math.max(1, Math.min(5000, brush.size));
  return brush;
}

/** `changes` without their sizes, leaving out presets with no other change. */
function withoutSizes(changes: ToolState['changes']) {
  const rest: Record<string, Partial<Brush>> = {};
  for (const [id, { size: _size, ...others }] of Object.entries(changes)) {
    if (Object.keys(others).length > 0) {
      rest[id] = others;
    }
  }

  return rest;
}

/** `record` without the entry `key`. */
function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const rest = { ...record };
  delete rest[key];
  return rest;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

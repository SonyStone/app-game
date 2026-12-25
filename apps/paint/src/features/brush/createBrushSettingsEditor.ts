import type { BrushResource } from '@app-game/abr-paint/resources';
import { defaultBrush, type Brush } from '@app-game/paint-core/brush';
import { createMemo, onCleanup, untrack } from 'solid-js';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import { brushView } from '../brush-editor';
import {
  chooseRenderPath,
  coverageMap,
  resolveDocument,
  roundDocumentText,
  syncHost,
  type BrushLibrary
} from '../brush-library';
import type { PaintEngine } from '../engine';
import type { createPenPressureProbe, createPressureCalibration } from '../pressure-calibration';
import { documentChanges, putDocumentFields, type BrushDocumentField } from './brushDocumentFields';
import {
  brushField,
  brushFieldPaths,
  changedBrushFields,
  compareVersions,
  putBrushField,
  type BrushFieldPath,
  type BrushVersion
} from './brushFieldWrites';
import type { BrushSelection, BrushSlot, createBrushTools, FieldOwner } from './createBrushTools';

/**
 * The brush studio's editing of the session's current brush, the same for every brush: the studio reads the brush's
 * document (`view`) and every edit is the document's next text (`edit`), which is resolved (Paint's round renderer or
 * the ABR one, chosen from the document alone), its new images uploaded, and then published. One model decides what an
 * edit publishes and what the studio shows until then: last writer wins per field, by Lamport version.
 *
 * - Fields and versions. Paint's own settings are fields (`brushFieldPaths`: size, flow, each member of the stroke...),
 *   and so is every leaf of the brush document (`BrushDocumentField`: each Photoshop group's values, the dual brush,
 *   the texture, the dynamics...). Every write of a field takes a version from the tools' write ledger
 *   (`tools.writes`), per preset and field: the board's and any other owner's as it changes the brush through the
 *   tools, an edit's as it is made. An edit writes the fields its document holds otherwise than the document it was
 *   made over (`latest`).
 * - Owners. A write of a field is recorded under its owner, the slot whose brush holds it and the slot's preset
 *   (`tools.owner`): the selected preset for every field but the size of the eraser erasing with the brush, which is
 *   the eraser's, and a size while sizes are shared, which is the slot's own. A pending field is its owner's: the echo
 *   shows it while its owner still owns the field shown, and it publishes into its owner's slot, the engine into the
 *   slot of the document's owner, even after another slot with the same preset became the active one.
 * - Pending. The edits not yet published are one record per selection: the latest edit's document, which every edit
 *   builds on, and for each field they wrote and its owner, the value and the version of the write.
 * - Echo. The studio shows the selected preset's document with the pending fields written in: the latest edit's
 *   document while nothing was written since it, else the accepted document with the pending fields that are still
 *   their field's latest write laid over it and the brush (`syncHost`). A size set on the board while an edit uploads
 *   shows at once; a flow the edit set and nobody wrote since stays; a scatter of a document accepted whole since, as
 *   `tools.setDocumentEdit` records it field by field, overtakes the pending scatter.
 * - Publication. The latest edit resolves after the turn it was made in (round and ribbon documents at once), so the
 *   edits of a drag each echo and only the last of a turn resolves and uploads. Its result is an asynchronous output
 *   rebased on arrival: when the accepted document changed under it, the pending fields still their field's latest
 *   write are laid over the accepted document again and that is resolved instead; otherwise the engine it resolved to
 *   is published with each pending field still its field's latest write, so a field written later by anyone keeps the
 *   later value.
 * - Selection. An edit is made for the preset the tools select at that moment, with that preset's document as `latest`
 *   gives it, and publishes to it, even while reactive reads still show the preset before. Every change of the
 *   selected preset starts a selection generation, a preset left and chosen again within one turn included; the edits
 *   of an earlier one never publish and the view shows the accepted document again.
 * - Outcome. `published` once the edit is the brush; `superseded` when a later edit, a revert or another selection
 *   overtook it, whether its upload succeeded or failed later; `failed` with the reason, also in `editError`, when the
 *   current edit could not be resolved or its images uploaded. A failed edit drops only the fields it wrote itself; the
 *   fields of the edits it overtook are resolved again without it, and dropped in turn if that fails too.
 *
 * `latest` serves write decisions; reads, availability and bounds come from `view`. The view is parsed when first
 * read, not at session start. `checkpoint` takes what Cancel returns to and `revert` returns to it: the document edit
 * and the brush as they were. `saveAs` saves the edited brush as a new preset and leaves the preset it came from as it
 * was at a checkpoint.
 */
export function createBrushSettingsEditor(session: BrushSettingsOwners) {
  const { tools, brush, library, engine } = session;
  const preset = createMemo(() => tools.preset());
  // Colors are the user's, not the brush's: changing them leaves the document alone.
  const live = createMemo(brush, { equals: sameSettings });
  /** The pending edits, the last edit's error, and the images of the latest edit, which the saved images lack. */
  const store = createTransactionalStore<{
    pending: Pending | undefined;
    error: string;
    edited: { preset: string; resources: readonly BrushResource[] } | undefined;
  }>({ pending: undefined, error: '', edited: undefined }, { shallow: true });
  /** The pending edits as staged, this event's included; not reactive. */
  const staged = () => store.peek((s) => s.pending);
  /** The pending edits as published; reactive. */
  const pending = () => store.state.pending;
  const text = createMemo(
    () => {
      // The echo decides by the ledger, which a write keeping the brush's values changes without changing `live`.
      tools.writes.version();
      return echoText(tools.selection(), live(), pending());
    },
    { lazy: true }
  );
  const view = createMemo(
    () => {
      const current = text();
      const edit = pending();
      // The latest edit's view, parsed when it was made, while the echo is its document.
      if (edit && current === edit.text && sameSelection(edit.selection, tools.selection())) {
        return edit.view;
      }

      return current === undefined ? undefined : brushView(current, live());
    },
    { lazy: true }
  );
  const saved = createMemo(
    () => {
      const found = library.find(preset());
      if (!found) {
        return undefined;
      }

      const host = { ...defaultBrush(), ...found.settings };
      try {
        const document = found.abrDocument ? syncHost(found.abrDocument, host) : roundDocumentText(found, host);
        return brushView(document, host);
      } catch {
        return undefined;
      }
    },
    { lazy: true }
  );
  /** The view `latest` last built, and what it was built from. */
  let latestCache: { from: readonly unknown[]; view: BrushView | undefined } | undefined;
  let disposed = false;
  /** The latest edit's resolution, which `saveAs` waits for. */
  let resolving = Promise.resolve<BrushEdit>({ status: 'published' });
  onCleanup(() => {
    disposed = true;
  });

  return {
    /** The current brush's document as the studio reads it; `undefined` for a brush that has none to edit. */
    view,
    /**
     * The document of the preset the tools select now, with every edit and every write of the brush made so far, this
     * turn's included, which `view` shows only once the turn's updates land. An edit composed in the same turn as
     * another, or as a change of preset, builds on this. Reactive like `view`.
     */
    latest(): BrushView | undefined {
      const selection = tools.selection();
      live();
      pending();
      tools.writes.version();
      tools.documentText(selection.preset);
      // What this turn staged, even within a tracking scope: write decisions build on it.
      return untrack(latestView);
    },
    /** The document of the chosen preset as saved, without the changes made since; reactive. */
    saved,
    /** Why the last edit failed; empty while it did not. Reactive. */
    editError: () => store.state.error,
    /**
     * Edits the document of the preset the tools select now to `next`, which should be `latest`'s text patched.
     * Resolves how the edit ended; see `BrushEdit` and the model above.
     */
    edit(next: string): Promise<BrushEdit> {
      resolving = update(next);
      return resolving;
    },
    /** Edits the current brush's document to `next`, like `edit`; resolves false when the edit failed. */
    update(next: string) {
      resolving = update(next);
      return resolving.then(({ status }) => status !== 'failed');
    },
    /** The images the latest edit of the chosen preset made, which its saved images lack; reactive. */
    resources: () => {
      const edits = store.state.edited;
      return edits?.preset === preset() ? edits.resources : [];
    },
    /**
     * What Cancel returns to, now: the chosen preset in its selection generation, its document edit, its document and
     * its brush settings.
     */
    checkpoint(): Checkpoint {
      const selection = tools.selection();
      const id = selection.preset;
      return {
        selection,
        preset: id,
        edit: tools.documentEdit(id),
        changes: tools.rememberedChanges(id),
        text: text(),
        brush: editableSettings(brush())
      };
    },
    /** Whether the brush or its document differs from `checkpoint`. */
    changedSince(checkpoint: Checkpoint) {
      return (
        sameSelection(checkpoint.selection, tools.selection()) &&
        (checkpoint.text !== text() || JSON.stringify(editableSettings(brush())) !== JSON.stringify(checkpoint.brush))
      );
    },
    /**
     * Puts back the document edit and brush settings of `checkpoint` and drops any pending edit. Returns false if the
     * selection changed, including a choice made earlier this turn.
     */
    revert(checkpoint: Checkpoint) {
      if (!sameSelection(checkpoint.selection, tools.currentSelection())) {
        return false;
      }

      setPending(undefined);
      setError('');
      tools.restoreDocumentEdit(checkpoint.preset, checkpoint.edit);
      // Cancel assigns every field it puts back, the stroke's members that keep their values included.
      tools.updateBrush(structuredClone(checkpoint.brush), { writer: 'studio', assigns: brushFieldPaths });
      return true;
    },
    saveAs
  };

  /**
   * Saves the brush as edited, once the edit still resolving has been published, as a new preset named `name`
   * (`savePresetAsStored`), which its tool then uses. The preset it came from, `checkpoint`'s, gets back the document
   * edit and the changes it had at `checkpoint`, so the edits saved into the copy do not stay on it. Resolves whether
   * the copy was saved: a failed edit or a refused write saves nothing, changes nothing, and shows why in `editError`;
   * so does another preset or selection generation chosen meanwhile, this turn's choice and a reset included, without
   * an error: the checkpoint is not that selection's.
   *
   * Once the edit is waited for, the save is asynchronous work dispatched before storage writes the copy: as it ends,
   * the copy is selected and the source's fields put back only where nothing was written since (see the tools'
   * `savePresetAsStored`, `restoreChanges` and `restoreDocumentEdit`).
   */
  async function saveAs(name: string, checkpoint: Checkpoint) {
    let waited: Promise<BrushEdit>;
    let edited: BrushEdit;
    do {
      waited = resolving;
      edited = await waited;
    } while (waited !== resolving);

    if (edited.status === 'failed' || !sameSelection(checkpoint.selection, tools.currentSelection())) {
      return false;
    }

    const source = checkpoint.preset;
    const dispatched = tools.writes.dispatch('studio');
    const saved = await tools.savePresetAsStored(name, undefined, dispatched);
    if (saved.isErr()) {
      setError(saved.error.message);
      return false;
    }

    tools.restoreDocumentEdit(source, checkpoint.edit, dispatched);
    tools.restoreChanges(source, checkpoint.changes, dispatched);
    return true;
  }

  /**
   * The document the studio shows for `selection` over `host`, the brush: the pending edits' echo while `edit` is
   * theirs, else the accepted document, else the round brush's own; `undefined` for a brush with none to edit.
   */
  function echoText(selection: BrushSelection, host: Brush, edit: Pending | undefined) {
    try {
      if (edit && sameSelection(edit.selection, selection)) {
        return unchangedSince(edit) ? edit.text : composed(edit, host);
      }

      const saved = accepted(selection.preset);
      if (saved) {
        return syncHost(saved, host);
      }

      return host.engine?.id === 'abr' ? undefined : roundDocumentText(library.find(selection.preset), host);
    } catch {
      return undefined;
    }
  }

  /** The document the preset `id` has now: its accepted edit, or its saved document; `undefined` for a round preset without one. */
  function accepted(id: string) {
    return tools.documentText(id) ?? library.find(id)?.abrDocument;
  }

  /**
   * Whether nothing was written to the edit's preset, nor to the owner of the size shown, since its latest edit was
   * made, nor its document accepted, nor a pending document field overtaken.
   */
  function unchangedSince(edit: Pending) {
    const id = edit.selection.preset;
    return (
      sameMarks(marks(id), edit.known.writes) &&
      accepted(id) === edit.known.accepted &&
      documentFieldsOf(edit).size === edit.documentFields
    );
  }

  /**
   * The latest writes of what the studio shows for preset `id`: of the preset, and of the size's owner with its id,
   * which the eraser erasing with the brush makes another preset.
   */
  function marks(id: string): Marks {
    const sizeOwner = tools.owner('size').preset;
    return [tools.writes.latest(id), sizeOwner, tools.writes.latest(sizeOwner)];
  }

  /**
   * The edit's document over what the preset has now: while its accepted document is the one the edit was made over,
   * the edit's own document, which holds every pending field, else, or with `rebuild`, that accepted document with
   * the pending document fields laid over it; then the brush `host` with the pending fields that are still their
   * field's latest write. Throws when the document cannot be written.
   */
  function composed(edit: Pending, host: Brush, rebuild = false) {
    const id = edit.selection.preset;
    const now = accepted(id);
    let document = edit.text;
    const fields = documentFieldsOf(edit);
    if (rebuild || now !== edit.known.accepted || fields.size !== edit.documentFields) {
      const base = now ?? roundDocumentText(library.find(id), host);
      document = putDocumentFields(base, fields);
    }

    return syncHost(document, overlay(edit, host));
  }

  /** `host` with the fields of `edit` that are still their field's latest write and whose owner owns them in `host`. */
  function overlay(edit: Pending, host: Brush): Brush {
    const patch: Partial<Brush> = {};
    for (const field of paintFieldsOf(edit)) {
      if (field.value !== undefined && sameOwner(tools.owner(field.field), field.owner)) {
        putBrushField(patch, host, field.field, field.value);
      }
    }

    return { ...host, ...patch };
  }

  /** `latest`'s view, from what the tools and the editor hold now; built again only when one of them changed. */
  function latestView(): BrushView | undefined {
    const selection = tools.currentSelection();
    const last = staged();
    const edit = last && sameSelection(last.selection, selection) ? last : undefined;
    if (edit && unchangedSince(edit)) {
      return edit.view;
    }

    const host = tools.currentBrush();
    // The library gives a new preset object on every read: its document stands for it.
    const from = [
      selection,
      edit,
      host,
      ...marks(selection.preset),
      tools.documentEdit(selection.preset),
      library.find(selection.preset)?.abrDocument
    ];
    if (latestCache?.from.every((part, index) => part === from[index])) {
      return latestCache.view;
    }

    const next = echoText(selection, host, edit);
    let built: BrushView | undefined;
    try {
      built = next === undefined ? undefined : brushView(next, host);
    } catch {
      built = undefined;
    }

    latestCache = { from, view: built };
    return built;
  }

  /**
   * Makes `next` the pending edit of the selected preset, echoed at once, and publishes it; see `resolve`. A document
   * that cannot be read fails at once and writes nothing: the edits still pending go on.
   */
  async function update(next: string): Promise<BrushEdit> {
    const selection = tools.currentSelection();
    setError('');
    let edit: Pending;
    try {
      edit = pend(selection, next);
    } catch (error) {
      return failed(error);
    }

    return resolve(edit);
  }

  /**
   * Publishes `edit`, the pending record: at once for a document Paint's round or ribbon renderer draws, which needs
   * neither images nor the ABR adapter; otherwise once it is resolved after this turn and its new images are resident
   * for the next stroke. The result is rebased on arrival (see the model above). A failure drops the fields the latest
   * edit wrote and resolves the rest again (`fail`).
   */
  async function resolve(edit: Pending): Promise<BrushEdit> {
    const current = () => !disposed && staged() === edit && sameSelection(edit.selection, tools.currentSelection());
    const superseded = { status: 'superseded' } as const;
    try {
      let view = edit.view;
      for (let round = 0; ; round++) {
        const native = view.photoshopPath ? undefined : chooseRenderPath(view.document);
        if (native && native.path !== 'abr') {
          publish(edit, view.text, native.settings, []);
          return { status: 'published' };
        }

        if (round === 0) {
          // The later edits of this turn overtake this one before it resolves anything.
          await Promise.resolve();
          if (!current()) {
            return superseded;
          }
        }

        const chosen = library.find(edit.selection.preset);
        const images = chosen?.assetIds?.length ? await library.assets(chosen) : undefined;
        if (!current()) {
          return superseded;
        }

        if (images?.isErr()) {
          throw new Error(images.error.message);
        }

        const coverage = images?.isOk() ? images.value : [];
        const {
          settings: resolved,
          resources = [],
          reasons
        } = await resolveDocument(view.document, coverageMap(coverage), tools.currentBrush());
        if (!current()) {
          return superseded;
        }

        if (!resolved) {
          throw new Error(reasons.join(', '));
        }

        if (resources.length) {
          const uploaded = await engine.putResources(resources);
          if (!current()) {
            return superseded;
          }

          if (uploaded.isErr()) {
            throw new Error(uploaded.error.message);
          }
        }

        const rebased = accepted(edit.selection.preset) === edit.known.accepted ? undefined : rebase(edit);
        if (!rebased) {
          publish(edit, view.text, resolved, resources);
          return { status: 'published' };
        }

        edit = rebased;
        view = rebased.view;
      }
    } catch (error) {
      if (!current()) {
        return superseded;
      }

      return fail(edit, error);
    }
  }

  /**
   * The pending record with `next` as the latest edit of `selection`: the fields its document holds otherwise than
   * `latest`'s, the document it was made over, recorded in the ledger as one write, with those of the edits still
   * pending. Throws when `next` cannot be read.
   */
  function pend(selection: BrushSelection, next: string): Pending {
    const id = selection.preset;
    const base = latestView();
    const host = tools.currentBrush();
    const view = brushView(next, host);
    // Both views read what the document leaves out from the brush as it is now, so only the document's changes differ.
    const after = view.brush;
    const written = base ? changedBrushFields(base.brush, after) : brushFieldPaths;
    const documentWritten = documentChanges(base?.text, next);
    const previous = staged();
    const fields = new Map(previous && sameSelection(previous.selection, selection) ? previous.fields : undefined);
    const own = new Set<string>();
    // One write per owner: the selected preset's, its document's fields included, and the eraser's for its size.
    const byOwner = new Map<string, { owner: FieldOwner; fields: PendingField[] }>();
    const join = (owner: FieldOwner, field: PendingField) => {
      const key = owner.preset + '\n' + owner.slot;
      byOwner.set(key, { owner, fields: [...(byOwner.get(key)?.fields ?? []), field] });
    };
    // The document describes the brush of the slot owning every field but the eraser's size: its fields are its owner's.
    const owner = tools.owner('flow');
    for (const field of documentWritten.keys()) {
      join(owner, field);
    }

    for (const path of written) {
      join(tools.owner(path), path);
    }

    for (const { owner, fields: names } of byOwner.values()) {
      const version = tools.writes.write(owner.preset, names, 'studio');
      for (const field of version ? names : []) {
        const value = field.startsWith('/')
          ? documentWritten.get(field as BrushDocumentField)
          : brushField(after, field as BrushFieldPath);
        const key = pendingKey(field, owner);
        fields.set(key, { field, owner, value, version: version! });
        own.add(key);
      }
    }

    const edit: Pending = {
      selection,
      text: next,
      view,
      fields,
      own,
      owner,
      known: { writes: marks(id), accepted: accepted(id) },
      documentFields: documentFieldsOf({ fields }).size,
      sizeOwner: tools.owner('size')
    };
    setPending(edit);
    return edit;
  }

  /**
   * `edit` made again over what its preset has now, as an asynchronous result is rebased: the accepted document with
   * its pending fields laid over it, made anew with `rebuild` even when it has not changed. The fields it carries stay
   * its own. Throws when the document cannot be written.
   */
  function rebase(edit: Pending, rebuild = false): Pending {
    const id = edit.selection.preset;
    const host = tools.currentBrush();
    const text = composed(edit, host, rebuild);
    const rebased: Pending = {
      ...edit,
      text,
      view: brushView(text, host),
      known: { writes: marks(id), accepted: accepted(id) },
      documentFields: documentFieldsOf(edit).size,
      sizeOwner: tools.owner('size')
    };
    setPending(rebased);
    return rebased;
  }

  /**
   * Ends `edit`, the current one, as failed with `error`: the fields it wrote itself are dropped, and the fields of
   * the edits it overtook, which it would have published, are resolved again without them as an edit of their own,
   * which `saveAs` waits for before it reports the failure.
   */
  function fail(edit: Pending, error: unknown): BrushEdit {
    const ended = failed(error);
    const rest = new Map([...edit.fields].filter(([field]) => !edit.own.has(field)));
    if (!rest.size) {
      setPending(undefined);
      return ended;
    }

    try {
      const retry = rebase({ ...edit, fields: rest, own: new Set(rest.keys()) }, true);
      resolving = resolve(retry).then(() => ended);
    } catch {
      setPending(undefined);
    }

    return ended;
  }

  /** Ends an edit that could not be published, showing why. */
  function failed(error: unknown): BrushEdit {
    const message = error instanceof Error ? error.message : String(error);
    setError(message);
    return { status: 'failed', message };
  }

  /**
   * Publishes `edit`, the current one, resolved from `document` to `resolved`: the document as the preset's edit, its
   * images, and, each into the slot of its owner while that owner still owns it, the engine, which the document's
   * owner's slot draws with, and each of its fields still that field's latest write, which then is no longer pending: a
   * flow pending for the brush while the eraser on the same preset is now active edits the brush, not the eraser.
   */
  function publish(edit: Pending, document: string, resolved: Partial<Brush>, resources: readonly BrushResource[]) {
    const id = edit.selection.preset;
    const chosen = library.find(id);
    /** Each pending field to publish with the value it publishes, while its owner still owns it. */
    const values = paintFieldsOf(edit).flatMap((field) => {
      // The document holds the pending value of a field its owner owned when the document was made.
      const fromDocument = field.field !== 'size' || sameOwner(field.owner, edit.sizeOwner);
      const value = fromDocument ? brushField(resolved, field.field) : field.value;
      return value === undefined || !tools.ownerStands(field.owner) ? [] : [{ ...field, value }];
    });
    const engine: Partial<Brush> = tools.ownerStands(edit.owner) ? { engine: resolved.engine } : {};
    /** What each slot takes: a patch of its brush and the pending fields the patch publishes. */
    const parts = new Map<BrushSlot, { patch: Partial<Brush>; held: BrushFieldPath[] }>();
    if ('engine' in engine) {
      parts.set(edit.owner.slot, { patch: { ...engine }, held: [] });
    }

    for (const { field, owner, value } of values) {
      const part = parts.get(owner.slot) ?? { patch: {}, held: [] };
      parts.set(owner.slot, part);
      putBrushField(part.patch, tools.slotBrush(owner.slot), field, value);
      part.held.push(field);
    }

    // The brush the document describes once published: the brush shown, with the fields of the owners it shows, while
    // the document's owner is shown; else the brush of that owner's slot with what the slot takes.
    const shown = sameOwner(tools.owner('flow'), edit.owner);
    const published: Brush = shown
      ? { ...tools.currentBrush(), ...engine }
      : { ...tools.slotBrush(edit.owner.slot), ...parts.get(edit.owner.slot)?.patch };
    for (const { field, owner, value } of shown ? values : []) {
      if (sameOwner(owner, tools.owner(field))) {
        putBrushField(published, published, field, value);
      }
    }

    // Written since the edit was made: its document takes the brush's fields as published.
    const text = unchangedSince(edit) ? document : syncHost(document, published);
    // A round brush whose document says no more than its settings needs no document edit.
    if (
      !chosen?.abrDocument &&
      published.engine?.id !== 'abr' &&
      sameDocument(text, roundDocumentText(chosen, published))
    ) {
      tools.restoreDocumentEdit(id, undefined);
    } else {
      tools.setDocumentEdit(id, text, resolved.engine, resources);
    }

    store.transact((draft) => {
      draft.edited = { preset: id, resources };
      draft.pending = undefined;
    });
    for (const [slot, { patch, held }] of parts) {
      tools.updateBrush(patch, { writer: 'studio', published: held, into: slot });
    }
  }

  /** Paint's fields among the fields `edit` wrote that are still their field's latest write. */
  function paintFieldsOf(edit: Pending) {
    return [...edit.fields.values()].filter(
      (field): field is PendingValue & { field: BrushFieldPath } => !field.field.startsWith('/') && holds(field)
    );
  }

  /**
   * The document fields `edit` wrote that are still their field's latest write, by field, as `putDocumentFields`
   * takes them.
   */
  function documentFieldsOf(edit: Pick<Pending, 'fields'>) {
    return new Map(
      [...edit.fields.values()]
        .filter((field) => field.field.startsWith('/') && holds(field))
        .map(({ field, value }) => [field as BrushDocumentField, value])
    );
  }

  /** Whether the pending `field` is still its field's latest write under its owner. */
  function holds(field: PendingValue) {
    return tools.writes.holds(field.owner.preset, field.field, field.version);
  }

  function setPending(pending: Pending | undefined) {
    store.transact((draft) => {
      draft.pending = pending;
    });
  }

  function setError(message: string) {
    store.transact((draft) => {
      draft.error = message;
    });
  }
}

/** How an edit of the brush's document ended; see the editor's `edit`. */
export type BrushEdit =
  | { readonly status: 'published' }
  | { readonly status: 'superseded' }
  | { readonly status: 'failed'; readonly message: string };

/** The document as the studio reads it; see `brushView`. */
type BrushView = ReturnType<typeof brushView>;

/** A field an edit writes: one of Paint's, or one of the document's. */
type PendingField = BrushFieldPath | BrushDocumentField;

/**
 * A pending field, its owner and value, `removed` for a document field the edit took out, and the version of its write
 * under its owner.
 */
type PendingValue = {
  readonly field: PendingField;
  readonly owner: FieldOwner;
  readonly value: unknown;
  readonly version: BrushVersion;
};

function sameOwner(a: FieldOwner, b: FieldOwner) {
  return a.slot === b.slot && a.preset === b.preset;
}

/** The key of a pending field: its owner's and its own, since a field written under two owners is two fields. */
function pendingKey(field: PendingField, owner: FieldOwner) {
  return field.startsWith('/') ? field : owner.preset + '\n' + owner.slot + '\n' + field;
}

/** The latest writes the studio shows a preset's document by; see `marks` in the editor. */
type Marks = readonly [BrushVersion | undefined, string, BrushVersion | undefined];

function sameMarks(a: Marks, b: Marks) {
  return compareVersions(a[0], b[0]) === 0 && a[1] === b[1] && compareVersions(a[2], b[2]) === 0;
}

/** The edits of one selection not yet published; see the model of `createBrushSettingsEditor`. */
type Pending = {
  /** The preset and selection generation the edits were made for. */
  readonly selection: BrushSelection;
  /** The latest edit's document, which every edit builds on, and its view. */
  readonly text: string;
  readonly view: BrushView;
  /**
   * For each field the edits wrote, by its key (`pendingKey`), the value written and the version of the write in the
   * tools' ledger.
   */
  readonly fields: ReadonlyMap<string, PendingValue>;
  /** The keys of the fields the latest edit wrote itself, which its failure drops; all of them for a retry. */
  readonly own: ReadonlySet<string>;
  /** Who owned the document's fields, every field but the eraser's size, when the latest edit was made. */
  readonly owner: FieldOwner;
  /**
   * The latest writes of what the studio shows (`marks`) and the preset's accepted document when the latest edit was
   * made: while they stand, `text` is the echo itself, and its resolution publishes as it is.
   */
  readonly known: { readonly writes: Marks; readonly accepted: string | undefined };
  /** How many of the edits' document fields still held when `text` was made; fewer since means one was overtaken. */
  readonly documentFields: number;
  /** Who owned the size when `text` was made: the document holds the size of that owner. */
  readonly sizeOwner: FieldOwner;
};

/** Whether two selections are the same preset in the same selection generation. */
function sameSelection(a: BrushSelection, b: BrushSelection) {
  return a === b || (a.preset === b.preset && a.generation === b.generation);
}

/** What Cancel returns to; see `checkpoint`. */
type Checkpoint = {
  selection: BrushSelection;
  preset: string;
  edit: ReturnType<BrushSettingsOwners['tools']['documentEdit']>;
  changes: ReturnType<BrushSettingsOwners['tools']['rememberedChanges']>;
  text: string | undefined;
  brush: ReturnType<typeof editableSettings>;
};

/** The brush settings a document edit can change, the engine included even when it is absent. */
function editableSettings(brush: Brush) {
  const { size, opacity, flow, mixing, hardness, spacing, pressureSize, pressureFlow, stroke, engine } = brush;
  return { size, opacity, flow, mixing, hardness, spacing, pressureSize, pressureFlow, stroke: { ...stroke }, engine };
}

/** Whether two brush settings differ only in their colors. */
function sameSettings(a: Brush, b: Brush) {
  return (Object.keys({ ...a, ...b }) as (keyof Brush)[]).every(
    (key) => key === 'color' || key === 'backgroundColor' || a[key] === b[key]
  );
}

/** Whether two document texts hold the same values, whatever the order of their keys, bindings and applied paths. */
function sameDocument(a: string, b: string) {
  return canonical(JSON.parse(a)) === canonical(JSON.parse(b));
}

/** A value's JSON with sorted keys, without empty `extensions` and `dynamics`, which mean what their absence does. */
function canonical(value: unknown, key = ''): string {
  if (Array.isArray(value)) {
    const items = value.map((item) => canonical(item));
    return '[' + (key === 'apply' || key === 'dynamics' ? items.sort() : items).join(',') + ']';
  }

  if (value && typeof value === 'object') {
    return (
      '{' +
      Object.keys(value)
        .filter((name) => {
          const item = (value as Record<string, unknown>)[name];
          return item !== undefined && !(['extensions', 'dynamics'].includes(name) && isEmpty(item));
        })
        .sort()
        .map((name) => JSON.stringify(name) + ':' + canonical((value as Record<string, unknown>)[name], name))
        .join(',') +
      '}'
    );
  }

  return JSON.stringify(value);
}

function isEmpty(value: unknown) {
  return Array.isArray(value) ? value.length === 0 : !!value && typeof value === 'object' && !Object.keys(value).length;
}

/**
 * The parts of the drawing session (`PaintSession`) the brush studio reads and edits: the brush tools and their
 * current brush, the preset library, and the pen's pressure calibration and probe.
 */
export type BrushStudioSession = {
  tools: Pick<ReturnType<typeof createBrushTools>, 'preset' | 'selection'>;
  brush: ReturnType<typeof createBrushTools>['brush'];
  library: Pick<BrushLibrary, 'find' | 'loadAll' | 'presets' | 'resources'>;
  pressureCalibration: ReturnType<typeof createPressureCalibration>;
  penPressure: ReturnType<typeof createPenPressureProbe>;
};

/** Internal brush editor dependencies, including the resource upload used to publish a draft. */
type BrushSettingsOwners = Pick<BrushStudioSession, 'brush'> & {
  library: Pick<BrushLibrary, 'find' | 'assets'>;
  tools: ReturnType<typeof createBrushTools>;
  engine: Pick<PaintEngine, 'putResources'>;
};

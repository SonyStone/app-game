import type { BrushResource } from '@app-game/abr-paint/resources';
import type { Brush } from '@app-game/paint-core/brush';
import { createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import { createImmediateSignal } from '../../shared/createImmediateSignal';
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
import {
  brushField,
  brushFieldPaths,
  changedBrushFields,
  putBrushField,
  type BrushFieldPath
} from './brushFieldWrites';
import type { BrushSelection, createBrushTools } from './createBrushTools';

/**
 * The brush studio's editing of the session's current brush, the same for every brush: the studio reads the brush's
 * document (`view`) and every edit is the document's next text (`edit`), which is resolved (Paint's round renderer or
 * the ABR one, chosen from the document alone), its new images uploaded, and then published. One model decides what an
 * edit publishes and what the studio shows until then:
 *
 * - Fields and writes. Paint's own settings are fields (`brushFieldPaths`: size, flow, each member of the stroke...).
 *   Every write of a field takes the next number of one sequence in the tools' write ledger (`tools.writes`), per
 *   preset and field: the board's and any other owner's as it changes the brush through the tools, an edit's as it is
 *   made. An edit writes the fields its document holds otherwise than the document it was made over (`latest`). The
 *   rest of the document, such as the Photoshop groups, only edits write.
 * - Pending. The edits not yet published are one record per selection: the latest edit's document, which every edit
 *   builds on, and for each field they wrote, the value and the number of the write.
 * - Echo. The studio shows the selected preset's document with the brush's fields written in (`syncHost`): the
 *   accepted document, or while edits are pending, the latest edit's document with the pending fields that are still
 *   their field's latest write laid over the brush. A size set on the board while an edit uploads shows at once; a
 *   flow the edit set and nobody wrote since stays.
 * - Publication. Last writer wins per field: the latest edit, once resolved and its images resident, publishes the
 *   engine its document resolves to and each pending field whose write is still the field's latest, so a field written
 *   later by anyone keeps the later value. Round and ribbon documents publish at once; an ABR document resolves after
 *   the turn it was made in, so the edits of a drag each echo and only the last of a turn resolves and uploads.
 * - Selection. An edit is made for the preset the tools select at that moment, with that preset's document as `latest`
 *   gives it, and publishes to it, even while reactive reads still show the preset before. Every change of the
 *   selected preset starts a selection generation, a preset left and chosen again within one turn included; the edits
 *   of an earlier one never publish and the view shows the accepted document again.
 * - Outcome. `published` once the edit is the brush; `superseded` when a later edit, a revert or another selection
 *   overtook it, whether its upload succeeded or failed later; `failed` with the reason, also in `editError`, when the
 *   current edit could not be resolved or its images uploaded. A failed edit's pending fields, which include those of
 *   the edits it overtook, are dropped: the brush keeps what it had and the view returns to it.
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
  const [pending, setPending, currentPending] = createImmediateSignal<Pending | undefined>(undefined);
  const [editError, setEditError] = createSignal('');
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
  // The images of the latest edit, which the preset's saved images lack.
  const [edited, setEdited] = createSignal<{ preset: string; resources: readonly BrushResource[] }>();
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
      tools.selection();
      live();
      pending();
      tools.writes.version();
      tools.documentText(untrack(preset));
      return latestView();
    },
    editError,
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
      const edits = edited();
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
     * Puts back the document edit and the brush settings of `checkpoint`, dropping any edit still resolving. Does
     * nothing once the tools select another preset or selection generation, this turn's choice included: the
     * checkpoint is not that selection's.
     */
    revert(checkpoint: Checkpoint) {
      if (!sameSelection(checkpoint.selection, tools.currentSelection())) {
        return;
      }

      setPending(undefined);
      setEditError('');
      tools.restoreDocumentEdit(checkpoint.preset, checkpoint.edit);
      tools.updateBrush(structuredClone(checkpoint.brush));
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
    const saved = await tools.savePresetAsStored(name);
    if (saved.isErr()) {
      setEditError(saved.error.message);
      return false;
    }

    tools.restoreDocumentEdit(source, checkpoint.edit);
    tools.restoreChanges(source, checkpoint.changes);
    return true;
  }

  /**
   * The document the studio shows for `selection` over `host`, the brush: the pending edits' echo while `edit` is
   * theirs, else the accepted document, else the round brush's own; `undefined` for a brush with none to edit.
   */
  function echoText(selection: BrushSelection, host: Brush, edit: Pending | undefined) {
    try {
      if (edit && sameSelection(edit.selection, selection)) {
        // Nothing written since the latest edit: its document is the echo.
        return tools.writes.latest(selection.preset) === edit.known
          ? edit.text
          : syncHost(edit.text, overlay(edit, host));
      }

      const chosen = library.find(selection.preset);
      const saved = tools.documentText(selection.preset) ?? chosen?.abrDocument;
      if (saved) {
        return syncHost(saved, host);
      }

      return host.engine?.id === 'abr' ? undefined : roundDocumentText(chosen, host);
    } catch {
      return undefined;
    }
  }

  /** `host` with the fields of `edit` that are still their field's latest write. */
  function overlay(edit: Pending, host: Brush): Brush {
    const patch: Partial<Brush> = {};
    for (const [path, field] of edit.fields) {
      if (field.value !== undefined && tools.writes.last(edit.selection.preset, path) === field.sequence) {
        putBrushField(patch, host, path, field.value);
      }
    }

    return { ...host, ...patch };
  }

  /** `latest`'s view, from what the tools and the editor hold now; built again only when one of them changed. */
  function latestView(): BrushView | undefined {
    const selection = tools.currentSelection();
    const last = currentPending();
    const edit = last && sameSelection(last.selection, selection) ? last : undefined;
    if (edit && tools.writes.latest(selection.preset) === edit.known) {
      return edit.view;
    }

    const host = tools.currentBrush();
    // The library gives a new preset object on every read: its document stands for it.
    const from = [
      selection,
      edit,
      host,
      tools.writes.latest(selection.preset),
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
   * Makes `next` the pending edit of the selected preset, echoed at once, and publishes it: at once for a document
   * Paint's round or ribbon renderer draws, which needs neither images nor the ABR adapter; otherwise once it is
   * resolved after this turn and its new images are resident for the next stroke.
   */
  async function update(next: string): Promise<BrushEdit> {
    const selection = tools.currentSelection();
    const chosen = library.find(selection.preset);
    setEditError('');
    let edit: Pending;
    try {
      edit = pend(selection, next);
    } catch (error) {
      // The edit would have carried the pending ones: they go with it.
      if (currentPending() && sameSelection(currentPending()!.selection, selection)) {
        setPending(undefined);
      }

      return failed(error);
    }

    const current = () =>
      !disposed && currentPending() === edit && sameSelection(edit.selection, tools.currentSelection());
    const superseded = { status: 'superseded' } as const;
    try {
      const native = edit.view.photoshopPath ? undefined : chooseRenderPath(edit.view.document);
      if (native && native.path !== 'abr') {
        publish(edit, native.settings, []);
        return { status: 'published' };
      }

      // The later edits of this turn overtake this one before it resolves anything.
      await Promise.resolve();
      if (!current()) {
        return superseded;
      }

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
      } = await resolveDocument(edit.view.document, coverageMap(coverage), tools.currentBrush());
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

      publish(edit, resolved, resources);
      return { status: 'published' };
    } catch (error) {
      if (!current()) {
        return superseded;
      }

      setPending(undefined);
      return failed(error);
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
    const previous = currentPending();
    const fields = new Map(previous && sameSelection(previous.selection, selection) ? previous.fields : undefined);
    const sequence = tools.writes.record(id, written);
    for (const path of written) {
      fields.set(path, { value: brushField(after, path), sequence });
    }

    const edit = { selection, text: next, view, fields, known: tools.writes.latest(id) };
    setPending(edit);
    return edit;
  }

  /** Ends an edit that could not be published, showing why. */
  function failed(error: unknown): BrushEdit {
    const message = error instanceof Error ? error.message : String(error);
    setEditError(message);
    return { status: 'failed', message };
  }

  /**
   * Publishes `edit`, the current one, resolved to `resolved`: its document as the preset's edit, its images, its
   * engine, and each of its fields still that field's latest write, which then is no longer pending.
   */
  function publish(edit: Pending, resolved: Partial<Brush>, resources: readonly BrushResource[]) {
    const id = edit.selection.preset;
    const chosen = library.find(id);
    const host = tools.currentBrush();
    const settings: Partial<Brush> = { engine: resolved.engine };
    for (const [path, field] of edit.fields) {
      const value = brushField(resolved, path);
      if (value !== undefined && tools.writes.last(id, path) === field.sequence) {
        putBrushField(settings, host, path, value);
      }
    }

    const published = { ...host, ...settings };
    // Written since the edit was made: its document takes the brush's fields as published.
    const text = tools.writes.latest(id) === edit.known ? edit.text : syncHost(edit.text, published);
    // A round brush whose document says no more than its settings needs no document edit.
    if (
      !chosen?.abrDocument &&
      published.engine?.id !== 'abr' &&
      sameDocument(text, roundDocumentText(chosen, published))
    ) {
      tools.restoreDocumentEdit(id, undefined);
    } else {
      tools.setDocumentEdit(id, text, settings.engine, resources);
    }

    setEdited({ preset: id, resources });
    setPending(undefined);
    tools.updateBrush(settings);
  }
}

/** How an edit of the brush's document ended; see the editor's `edit`. */
export type BrushEdit =
  | { readonly status: 'published' }
  | { readonly status: 'superseded' }
  | { readonly status: 'failed'; readonly message: string };

/** The document as the studio reads it; see `brushView`. */
type BrushView = ReturnType<typeof brushView>;

/** The edits of one selection not yet published; see the model of `createBrushSettingsEditor`. */
type Pending = {
  /** The preset and selection generation the edits were made for. */
  readonly selection: BrushSelection;
  /** The latest edit's document, which every edit builds on, and its view. */
  readonly text: string;
  readonly view: BrushView;
  /** For each field the edits wrote, the value written and the number of the write in the tools' ledger. */
  readonly fields: ReadonlyMap<BrushFieldPath, { readonly value: unknown; readonly sequence: number }>;
  /** The preset's latest write number when the latest edit was made: while it stands, `text` is the echo itself. */
  readonly known: number;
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
 * current brush, the preset library, the engine's resource uploads, and the pen's pressure calibration and probe.
 */
export type BrushStudioSession = {
  tools: Pick<ReturnType<typeof createBrushTools>, 'preset' | 'slot' | 'erasesWithBrush' | 'selection'>;
  brush: ReturnType<typeof createBrushTools>['brush'];
  library: BrushLibrary;
  pressureCalibration: ReturnType<typeof createPressureCalibration>;
  penPressure: ReturnType<typeof createPenPressureProbe>;
};

/** Internal brush editor dependencies, including the resource upload used to publish a draft. */
type BrushSettingsOwners = Pick<BrushStudioSession, 'brush' | 'library'> & {
  tools: ReturnType<typeof createBrushTools>;
  engine: Pick<PaintEngine, 'putResources'>;
};

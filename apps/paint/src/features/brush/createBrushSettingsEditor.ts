import type { BrushResource } from '@app-game/abr-paint/resources';
import type { Brush } from '@app-game/paint-core/brush';
import { brushSchema, parseDocument } from '@app-game/paint-core/paintbrush/document';
import { createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import { brushView } from '../brush-editor';
import {
  chooseRenderPath,
  coverageMap,
  documentFormValues,
  documentHost,
  resolveDocument,
  roundDocumentText,
  syncHost,
  type BrushLibrary
} from '../brush-library';
import type { PaintEngine } from '../engine';
import type { createPenPressureProbe, createPressureCalibration } from '../pressure-calibration';
import type { createBrushTools } from './createBrushTools';

/**
 * The brush studio's editing of the session's current brush, the same for every brush: the studio reads the brush's
 * document (`view`) and every edit is the document's next text (`update`), which is patched, resolved (choosing Paint's
 * round renderer or the ABR one from the document alone), its new images uploaded and then published under a
 * revision guard, so a late answer for an older edit or another preset is dropped. Until then the view echoes the
 * edit, and `latest` holds it at once, so edits made in one turn build on each other. The document is the preset's
 * accepted edit, else its saved document, else the round brush's own; Paint's own settings changed outside the studio,
 * as on the board, are written into it as they change (see `syncHost`), the echo of an edit still resolving included.
 * An edit publishes only the settings its document changed, with those of the edits it overtook, merged into the brush
 * as last written, so a size set while its images upload stays and edits of one turn all land. Leaving the preset
 * drops the edits still resolving for it: they end `superseded` and its view returns to its accepted document. The
 * view is parsed when first read, not at session start.
 *
 * `checkpoint` takes what Cancel returns to and `revert` returns to it: the document edit and the brush as they were.
 * `saveAs` saves the edited brush as a new preset and leaves the preset it came from as it was at a checkpoint.
 */
export function createBrushSettingsEditor(session: Pick<BrushStudioSession, 'tools' | 'brush' | 'library' | 'engine'>) {
  const { tools, brush, library, engine } = session;
  const preset = createMemo(() => tools.preset());
  // Colors are the user's, not the brush's: changing them leaves the document alone.
  const live = createMemo(brush, { equals: sameSettings });
  const [pending, setPending] = createSignal<{ preset: string; text: string }>();
  const [editError, setEditError] = createSignal('');
  const text = createMemo(
    () => {
      const id = preset();
      const echo = pending();
      const chosen = library.find(id);
      const saved = echo?.preset === id ? echo.text : (tools.documentText(id) ?? chosen?.abrDocument);
      try {
        if (saved) {
          return syncHost(saved, live());
        }

        return live().engine?.id === 'abr' ? undefined : roundDocumentText(chosen, live());
      } catch {
        return undefined;
      }
    },
    { lazy: true }
  );
  const view = createMemo(
    () => {
      const current = text();
      return current === undefined ? undefined : brushView(current, live());
    },
    { lazy: true }
  );
  /**
   * The latest edit while reactive reads still show the one before it: from the edit until the turn's updates land.
   * Its view is parsed when first asked for.
   */
  let draft: { preset: string; text: string; view?: ReturnType<typeof brushView> } | undefined;
  // The images of the latest edit, which the preset's saved images lack.
  const [edited, setEdited] = createSignal<{ preset: string; resources: readonly BrushResource[] }>();
  /**
   * The brush as the editor last wrote it while reactive reads still show the one before: what an edit published in
   * the same turn as another builds on.
   */
  let written: { preset: string; brush: Brush } | undefined;
  /** The settings the edits still resolving changed, which none has published yet; see `editedKeys`. */
  let unpublished: { preset: string; keys: Set<PublishedKey> } | undefined;
  let revision = 0;
  /** The latest edit's resolution, which `saveAs` waits for. */
  let resolving = Promise.resolve<BrushEdit>({ status: 'published' });
  onCleanup(() => {
    revision++;
  });
  // Leaving a preset drops its edits still resolving, so coming back neither shows nor reports them.
  createEffect(preset, (id, previous) => {
    if (previous !== undefined && previous !== id) {
      forget();
    }
  });

  return {
    /** The current brush's document as the studio reads it; `undefined` for a brush that has none to edit. */
    view,
    /**
     * The current brush's document with every edit made so far, this turn's included, which `view` shows only once
     * the turn's updates land. An edit composed in the same turn as another builds on this. Reactive like `view`.
     */
    latest(): ReturnType<typeof brushView> | undefined {
      const current = view();
      const id = untrack(preset);
      return draft?.preset === id ? (draft.view ??= brushView(draft.text, untrack(live))) : current;
    },
    editError,
    /**
     * Edits the current brush's document to `next`. Resolves `published` once the edit is the brush, `superseded` when
     * a later edit, a revert or another preset overtook it, and `failed` with the reason, also shown in `editError`.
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
    /** What Cancel returns to, now: the chosen preset, its document edit, its document and its brush settings. */
    checkpoint(): Checkpoint {
      const id = preset();
      return {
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
        checkpoint.preset === preset() &&
        (checkpoint.text !== text() || JSON.stringify(editableSettings(brush())) !== JSON.stringify(checkpoint.brush))
      );
    },
    /** Puts back the document edit and the brush settings of `checkpoint`, dropping any edit still resolving. */
    revert(checkpoint: Checkpoint) {
      forget();
      setEditError('');
      if (checkpoint.preset !== preset()) {
        return;
      }

      tools.restoreDocumentEdit(checkpoint.preset, checkpoint.edit);
      tools.updateBrush(structuredClone(checkpoint.brush));
    },
    saveAs
  };

  /**
   * Saves the brush as edited, once the edit still resolving has been published, as a new preset named `name`
   * (`savePresetAsStored`), which its tool then uses. The preset it came from, `checkpoint`'s, gets back the document
   * edit and the changes it had at `checkpoint`, so the edits saved into the copy do not stay on it. Resolves whether
   * the copy was saved: a failed edit, another preset chosen meanwhile, or a refused write saves nothing, changes
   * nothing, and shows why in `editError`.
   */
  async function saveAs(name: string, checkpoint: Checkpoint) {
    let waited: Promise<BrushEdit>;
    let edited: BrushEdit;
    do {
      waited = resolving;
      edited = await waited;
    } while (waited !== resolving);

    const source = preset();
    if (edited.status === 'failed' || source !== checkpoint.preset) {
      return false;
    }

    const saved = await tools.savePresetAsStored(name);
    if (saved.isErr()) {
      setEditError(saved.error.message);
      return false;
    }

    tools.restoreDocumentEdit(source, checkpoint.edit);
    tools.restoreChanges(source, checkpoint.changes);
    return true;
  }

  /** Drops the edits still resolving: they end `superseded`, and the view returns to the accepted document. */
  function forget() {
    revision++;
    draft = undefined;
    written = undefined;
    unpublished = undefined;
    setPending(undefined);
  }

  /** The brush as last written, this turn's publications included. */
  function writtenBrush(id: string) {
    return written?.preset === id ? written.brush : untrack(brush);
  }

  /**
   * Echoes `next` at once and publishes it once resolved and its new images are resident for the next stroke. A
   * document Paint's round renderer draws publishes at once, as it needs neither images nor the ABR adapter.
   */
  async function update(next: string): Promise<BrushEdit> {
    const id = untrack(preset);
    const chosen = library.find(id);
    const host = writtenBrush(id);
    // The settings this edit changes, judged on the document it was made over; the others keep the brush's values.
    const base = draft?.preset === id ? draft.text : untrack(text);
    if (unpublished?.preset !== id) {
      unpublished = { preset: id, keys: new Set() };
    }

    for (const key of editedKeys(base, next, host)) {
      unpublished.keys.add(key);
    }

    const version = ++revision;
    const echo = { preset: id, text: next };
    draft = echo;
    setEditError('');
    setPending(echo);
    // Queued after the write above, so after the update it schedules: reactive reads show the edit from then on.
    queueMicrotask(() => {
      if (draft === echo) {
        draft = undefined;
      }
    });
    const current = () => version === revision && untrack(preset) === id;
    const superseded = { status: 'superseded' } as const;
    try {
      const document = parseDocument(next, brushSchema);
      const native = chooseRenderPath(document);
      if (native.path !== 'abr') {
        publish(next, native.settings, []);
        return { status: 'published' };
      }

      const images = chosen?.assetIds?.length ? await library.assets(chosen) : undefined;
      if (images?.isErr()) {
        throw new Error(images.error.message);
      }

      const coverage = images?.isOk() ? images.value : [];
      const {
        settings: resolved,
        resources = [],
        reasons
      } = await resolveDocument(document, coverageMap(coverage), host);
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

      publish(next, resolved, resources);
      return { status: 'published' };
    } catch (error) {
      if (!current()) {
        return superseded;
      }

      if (draft === echo) {
        draft = undefined;
      }

      unpublished = undefined;
      const message = error instanceof Error ? error.message : String(error);
      setPending(undefined);
      setEditError(message);
      return { status: 'failed', message };
    }

    /**
     * Publishes the resolved document: its edit, its images, and the brush settings it and the edits it overtook
     * changed, merged into the brush as last written, so a setting changed elsewhere while the edit resolved keeps its
     * newer value.
     */
    function publish(text: string, resolved: Partial<Brush>, resources: readonly BrushResource[]) {
      const settings = pickSettings(publishedSettings(resolved), unpublished?.keys ?? new Set());
      const published = { ...writtenBrush(id), ...settings };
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
      tools.updateBrush(settings);
      unpublished = undefined;
      const wrote = { preset: id, brush: published };
      written = wrote;
      queueMicrotask(() => {
        if (written === wrote) {
          written = undefined;
        }
      });
      setPending(undefined);
    }
  }
}

/** How an edit of the brush's document ended; see the editor's `edit`. */
export type BrushEdit =
  | { readonly status: 'published' }
  | { readonly status: 'superseded' }
  | { readonly status: 'failed'; readonly message: string };

/** What Cancel returns to; see `checkpoint`. */
type Checkpoint = {
  preset: string;
  edit: ReturnType<BrushStudioSession['tools']['documentEdit']>;
  changes: ReturnType<BrushStudioSession['tools']['rememberedChanges']>;
  text: string | undefined;
  brush: ReturnType<typeof editableSettings>;
};

/** The brush settings a document edit can change, the engine included even when it is absent. */
function editableSettings(brush: Brush) {
  const { size, opacity, flow, mixing, hardness, spacing, pressureSize, pressureFlow, stroke, engine } = brush;
  return { size, opacity, flow, mixing, hardness, spacing, pressureSize, pressureFlow, stroke: { ...stroke }, engine };
}

/**
 * The settings of a resolved document that the studio publishes: the engine (absent for Paint's round renderer) and
 * Paint's own settings it holds. The tool and the colors stay as they are.
 */
function publishedSettings(settings: Partial<Brush>): Partial<Brush> {
  const published: Partial<Brush> = { engine: settings.engine };
  for (const key of publishedKeys) {
    if (settings[key] !== undefined) {
      Object.assign(published, { [key]: settings[key] });
    }
  }

  return published;
}

/** Paint's own settings a document edit can change and publish; the engine is published whole with every edit. */
const publishedKeys = [
  'size',
  'opacity',
  'flow',
  'hardness',
  'spacing',
  'pressureSize',
  'pressureFlow',
  'mixing',
  'stroke'
] as const satisfies readonly (keyof Brush)[];

type PublishedKey = (typeof publishedKeys)[number];

/**
 * The Paint settings the document `next` holds otherwise than `base`, the document the edit was made over: every one
 * when there was none or either cannot be read. `fallback` stands for what a document leaves out.
 */
function editedKeys(base: string | undefined, next: string, fallback: Brush): readonly PublishedKey[] {
  if (base === undefined) {
    return publishedKeys;
  }

  try {
    const before = hostOf(base, fallback);
    const after = hostOf(next, fallback);
    return publishedKeys.filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
  } catch {
    return publishedKeys;
  }
}

/** Paint's settings the document `text` holds; see `documentHost`. */
function hostOf(text: string, fallback: Brush) {
  const document = parseDocument(text, brushSchema);
  return documentHost(document, documentFormValues(document), fallback);
}

/** The settings of `published` among `keys`, the engine always included: the document owns it whole. */
function pickSettings(published: Partial<Brush>, keys: ReadonlySet<PublishedKey>): Partial<Brush> {
  const picked: Partial<Brush> = { engine: published.engine };
  for (const key of keys) {
    if (published[key] !== undefined) {
      Object.assign(picked, { [key]: published[key] });
    }
  }

  return picked;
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
  tools: ReturnType<typeof createBrushTools>;
  brush: ReturnType<typeof createBrushTools>['brush'];
  library: BrushLibrary;
  engine: Pick<PaintEngine, 'putResources'>;
  pressureCalibration: ReturnType<typeof createPressureCalibration>;
  penPressure: ReturnType<typeof createPenPressureProbe>;
};

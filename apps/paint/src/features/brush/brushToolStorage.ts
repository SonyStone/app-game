import { defaultBrush, type Brush } from '@app-game/paint-core/brush';
import { brushSchema, parseDocument } from '@app-game/paint-core/paintbrush/document';
import { normalizeStrokeSettings } from '@app-game/paint-core/strokeSettings';
import {
  hostExtension,
  hostSettings,
  legacySampledId,
  loadAbrConversion,
  nativePresetText,
  readNativePreset,
  type BrushLibrary,
  type BrushPreset,
  type BrushStorage
} from '../brush-library';
import {
  type DocumentEdit,
  type PaintTool,
  type BrushSlot,
  brushSlots,
  type ToolState,
  initialState,
  defaultSlot
} from './brushToolState';

type RestoreOptions = {
  library: Pick<BrushLibrary, 'find' | 'load'> & Partial<Pick<BrushLibrary, 'assets'>>;
  onError?: (message: string) => void;
};

/** Loads only presets referenced by the saved slots and drafts. The caller merges against concurrent writes. */
export async function readBrushTools(options: RestoreOptions & { storage?: Pick<BrushStorage, 'readState'> }) {
  const stored = await options.storage?.readState();
  await Promise.all(storedPresetIds(stored).map((id) => options.library.load(id)));
  const storedDrafts = isRecord(stored) && isRecord(stored.documentEdits) ? stored.documentEdits : {};
  /** The stored document edits whose saved document is still the one they were made over. */
  const texts: Record<string, string> = {};
  for (const [id, draft] of Object.entries(storedDrafts)) {
    if (!options.library.assets || !isRecord(draft) || typeof draft.abrDocument !== 'string') {
      continue;
    }

    const preset = await options.library.load(id);
    if (preset && draft.base === preset.abrDocument) {
      texts[id] = draft.abrDocument;
    }
  }

  const restored = restoredState(stored, options.library.find, options.onError);
  if (restored) {
    for (const slot of brushSlots) {
      await restoreSampledSlot(options, restored.state.slots[slot], slot, stored);
    }
  }

  return { restored, texts };
}

/** Draft documents survive reopening the studio. Their GPU masks regenerate from shared assets. */
export function storedBrushTools(
  value: ToolState,
  edits: Readonly<Record<string, DocumentEdit>>,
  find: BrushLibrary['find']
) {
  const valid = Object.keys(edits).flatMap((id) => {
    const edit = validEdit(edits, id, find);
    return edit ? [[id, { base: edit.base, abrDocument: edit.abrDocument }] as const] : [];
  });
  const documents = Object.fromEntries(valid);
  const slots = Object.fromEntries(
    brushSlots.map((slot) => {
      const { legacyBrush, ...entry } = value.slots[slot];
      return [slot, { ...entry, brush: legacyBrush ?? entry.brush }];
    })
  );
  return { ...value, slots, ...(valid.length && { documentEdits: documents }) };
}

/** The edit of `id` among `edits`, unless the saved document it was made over has changed since. */
export function validEdit(edits: Readonly<Record<string, DocumentEdit>>, id: string, find: BrushLibrary['find']) {
  const edit = Object.hasOwn(edits, id) ? edits[id] : undefined;
  return edit && edit.base === find(id)?.abrDocument ? edit : undefined;
}

/** The stored document edit `text` of preset `id` resolved with its images; `undefined`, reported, when it fails. */
export async function resolveStoredDraft(
  options: RestoreOptions,
  id: string,
  text: string
): Promise<DocumentEdit | undefined> {
  try {
    const preset = options.library.find(id)!;
    const images = await options.library.assets!(preset);
    if (images.isErr()) {
      throw new Error(images.error.message);
    }

    const { resolveDraft } = await loadAbrConversion();
    const { engine, resources } = await resolveDraft(text, images.value);
    return { base: preset.abrDocument, abrDocument: text, engine, resources };
  } catch (error) {
    options.onError?.('Could not restore brush edits: ' + String(error));
    return undefined;
  }
}

/** Builds a sampled slot from its own settings and the selected preset's durable coverage. */
async function restoreSampledSlot(
  options: RestoreOptions,
  entry: ToolState['slots'][BrushSlot],
  slot: BrushSlot,
  stored: unknown
) {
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

/** Slot settings as published, before a native document replaces them during restore. */
export type RestoredTools = {
  state: ToolState;
  published: Partial<Record<BrushSlot, Brush>>;
};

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
): RestoredTools | undefined {
  if (!isRecord(stored) || stored.version !== 2 || !isRecord(stored.slots) || !isRecord(stored.colors)) {
    return undefined;
  }

  const fallback = initialState();
  const slots = { ...fallback.slots };
  const published: RestoredTools['published'] = {};
  for (const slot of brushSlots) {
    const entry = stored.slots[slot];
    if (!isRecord(entry) || !isRecord(entry.brush)) {
      continue;
    }

    const preset = typeof entry.preset === 'string' ? find(entry.preset) : undefined;
    const brush = restoredBrush(entry.brush);
    published[slot] = brush;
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

  const state: ToolState = {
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

  return { state, published };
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

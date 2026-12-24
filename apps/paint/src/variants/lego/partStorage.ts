import { onSettled } from 'solid-js';
import { z } from 'zod';
import { boardSettingsKey, settingsKeys, settingsStore } from '../../shared/settings/settingsStore';
import {
  findPart,
  frameAt,
  maxSpan,
  newId,
  panelData,
  panelFrame,
  partData,
  placeBlock,
  type Board,
  type Panel,
  type Part
} from './board';
import { cellGap, referenceCell } from './grid';
import { layersKit } from './layersKit';
import { swatchPanelParts } from './swatchPanelParts';

/** Old records used this pitch when saving pixel positions. */
const pitch = referenceCell + cellGap;

/** Reads parts independently, retaining malformed records behind safe layout fields. */
export const storedPart = z.unknown().transform((record): Part => {
  const parsed = partSchema.safeParse(record);

  if (parsed.success) {
    return { ...parsed.data, span: clampSpan(parsed.data.span), [partData]: { record, invalid: false } };
  }

  const fields = record !== null && typeof record === 'object' ? record : {};
  const cell = cellSchema.safeParse('cell' in fields ? fields.cell : undefined);
  const span = spanSchema.safeParse('span' in fields ? fields.span : undefined);
  const placement = placementSchema.safeParse('placement' in fields ? fields.placement : undefined);
  const layout = {
    ...(placement.success && { placement: placement.data }),
    id: 'id' in fields && typeof fields.id === 'string' ? fields.id : newId('missing'),
    kind: 'kind' in fields && typeof fields.kind === 'string' ? fields.kind : 'unknown',
    cell: cell.success ? cell.data : { column: 0, row: 0 },
    span: span.success ? clampSpan(span.data) : { columns: 1, rows: 1 }
  };

  return {
    ...layout,
    [partData]: { record, invalid: true, initial: layout }
  };
});

/**
 * Reads a board panel on its own, so one unreadable field costs neither the board nor the panel: each field that
 * fails is replaced by a safe one (an unread position by the view's middle, an unknown dock side or flag by none),
 * and the stored record is kept beside the panel to be written back with the user's changes (see `preserveRecord`).
 */
export const storedPanel = z.unknown().transform((record): Panel & { bench?: true } => {
  const parsed = panelSchema.safeParse(record);

  if (parsed.success) {
    return parsed.data;
  }

  const fields: Record<string, unknown> = record !== null && typeof record === 'object' ? { ...record } : {};
  const repaired: string[] = [];
  const panel: Record<string, unknown> = { ...fields };

  for (const [key, schema] of Object.entries(panelSchema.shape)) {
    if (!(key in fields)) {
      continue;
    }

    const field = schema.safeParse(fields[key]);

    if (field.success) {
      panel[key] = field.data;
      continue;
    }

    repaired.push(key);
    delete panel[key];
  }

  const at = fields.at !== null && typeof fields.at === 'object' ? (fields.at as Record<string, unknown>) : {};
  const required = {
    id: typeof fields.id === 'string' ? fields.id : newId('panel'),
    at: { x: finiteOr(at.x, 0.5), y: finiteOr(at.y, 0.5) },
    parts: Array.isArray(fields.parts) ? (panel.parts as Part[]) : []
  };
  const initial = { ...panel, ...required };

  for (const key of Object.keys(required)) {
    if (!repaired.includes(key) && !(key in fields)) {
      repaired.push(key);
    }
  }

  return { ...(initial as unknown as Panel), [panelData]: { record, repaired, initial } };
});

/** Opaque collection entries are displayed with safe fields and serialized as their original record. */
export const opaqueData = Symbol('opaque stored data');

/**
 * Reads legacy data as version 1 and writes current envelopes without dropping unknown envelope fields.
 * Newer versions are read-only, even if parsing fails. Hard failures are backed up before defaults may replace
 * them, and `onSavingError` is told the backup's key. Failed reads/backups disable writes; failed writes can be retried. `onSavingError` reports each failure
 * or refused write so a dismissed notice can be shown again. Initial notices run after the owner settles; write
 * failures are reported synchronously. Edits always remain available in memory.
 */
export function createPartStorage<T>(
  key: string,
  field: 'board' | 'kits',
  fallback: T,
  parse: (data: unknown, version: number) => T,
  onSavingError?: (message: string) => void
) {
  const storageKey = field === 'kits' ? settingsKeys.workspace.kits : boardSettingsKey(key);
  let writable = true;
  /** Whether the key holds data, readable or not: a board or kits the user once saved. */
  let present = false;
  let envelope: Record<string, unknown> = {};
  const label = field === 'board' ? 'Board' : 'Kit';
  let message = `${label} changes can't be saved on this device.`;
  /** Where unreadable data was kept, told once the owner settles. */
  let kept: string | undefined;
  const read = (): T => {
    const raw = settingsStore.readRaw(storageKey);
    if (raw === undefined) {
      writable = false;
      return fallback;
    }

    if (raw === null) {
      return fallback;
    }

    present = true;
    try {
      const data: unknown = JSON.parse(raw);

      if (data !== null && typeof data === 'object' && 'version' in data) {
        const parsed = z.looseObject({ version: z.number().int().min(1) }).parse(data);
        envelope = parsed;
        const version = parsed.version;

        if (version > currentVersion) {
          writable = false;
          message = `${label} changes can't be saved because this data was saved by a newer Paint version. Open it in that version to save changes.`;
        }

        return parse(envelope[field], version);
      }

      return parse(data, 1);
    } catch {
      if (!writable) {
        return fallback;
      }

      kept = settingsStore.backupRaw(storageKey, raw);
      writable = kept !== undefined;

      return fallback;
    }
  };
  const initial = read();

  if (!writable) {
    onSettled(() => {
      onSavingError?.(message);
    });
  } else if (kept !== undefined) {
    const what = field === 'board' ? 'Your board' : 'Your kits';
    const notice = `${what} couldn't be read, so the default is shown. A copy was kept on this device as "${kept}".`;
    onSettled(() => {
      onSavingError?.(notice);
    });
  }

  return {
    initial,
    /** Whether the key holds data now: read at start, set by a write, cleared by `clear`. */
    present: () => present,
    /** Stores edits with opaque records intact; reports failures without discarding in-memory edits. */
    write(value: T) {
      if (!writable) {
        onSavingError?.(message);
        return;
      }

      try {
        const raw = JSON.stringify({ ...envelope, version: currentVersion, [field]: value }, preserveRecord);
        if (settingsStore.writeRaw(storageKey, raw)) {
          present = true;
          return;
        }
      } catch {
        // Retain the feature's current value when serialization fails.
      }

      onSavingError?.(message);
    },
    /**
     * Removes the stored data, unknown envelope fields included, so the next read gives `fallback`. Refused like a
     * write where writes are, reporting through `onSavingError`; returns whether the data is gone.
     */
    clear() {
      if (!writable) {
        onSavingError?.(message);
        return false;
      }

      if (!settingsStore.remove(storageKey)) {
        onSavingError?.(message);
        return false;
      }

      envelope = {};
      present = false;
      return true;
    }
  };
}

/** Migrates complete panel layouts, so inline replacements use the same block push rules as an edit. */
export function migrateParts(parts: Part[], version: number) {
  let current = parts;
  const owned: OwnedPanel[] = [];
  for (const migration of migrations) {
    if (version >= migration.version) {
      continue;
    }

    for (const candidate of [...current]) {
      const part = current.find((part) => part.id === candidate.id)!;
      if (part[partData]?.invalid) {
        continue;
      }

      const result = migration.run(part);
      owned.push(...result.owned);
      current = result.block
        ? placeBlock(
            current.filter((other) => other.id !== part.id),
            result.block,
            part.cell
          )
        : current.map((other) => (other.id === part.id ? result.part : other));
    }
  }

  return { parts: current, owned };
}

/** Runs legacy opener migrations before replacing window chrome with a floating flag in version 5. */
export function migrateWindows(board: Board, version: number): Board {
  const legacy = migrateV4Windows(board, version);
  return version < 5 ? { ...legacy, panels: legacy.panels.map(migrateFloating) } : legacy;
}

/**
 * Converts a legacy window at its stored top-left, discarding its name, icon and visibility state.
 * Unknown window fields survive under `legacyWindow`; unknown panel fields remain in place.
 */
export function migrateFloating<T extends object>(record: T): Omit<T, 'window'> & { floating?: true } {
  const { window, ...fields } = record as T & { window?: Record<string, unknown> };

  if (!window || typeof window !== 'object') {
    return record;
  }

  const unknown = Object.fromEntries(
    Object.entries(window).filter(([key]) => !['name', 'icon', 'collapsed', 'open', 'placed'].includes(key))
  );
  return { ...fields, ...(Object.keys(unknown).length ? { legacyWindow: unknown } : {}), floating: true };
}

/** Legacy input only. Runtime panels expose just `floating`. */
type LegacyPanel = Panel & { window?: Record<string, unknown>; bench?: true };

/** Version 4 frees action-owned panels and orphan windows, removes openers, and closes safe toolbar gaps. */
function migrateV4Windows(board: Board, version: number): Board {
  if (version >= 4) {
    return board;
  }

  const view = { width: 1200, height: 900 };
  const removed = new Set<string>();
  const converted: LegacyPanel[] = (board.panels as LegacyPanel[]).map((panel) => {
    const { owner } = panel;
    const host = owner ? findPart(board, owner) : undefined;
    if (!panel.window && host?.part.kind !== 'action:layers') {
      return panel;
    }

    const window = panel.window ?? { name: 'Layers' };
    const free = { ...panel };
    delete free.owner;
    delete free.offset;

    if (host && !host.part.kind.startsWith('action:')) {
      const folder = { ...panel };
      delete folder.window;
      return folder;
    }

    if (owner) {
      removed.add(owner);
    }

    const legacy = legacyFrame(panel).rect;
    const anchor = host && panelFrame(pitch, host.panel, view).origin;
    const at =
      owner && !window.placed && host && anchor
        ? {
            x: (anchor.x + (host.part.cell.column + host.part.span.columns) * pitch + 10) / view.width,
            y: (anchor.y + host.part.cell.row * pitch) / view.height
          }
        : { x: panel.at.x + legacy.left / view.width, y: panel.at.y + legacy.top / view.height };
    return {
      ...free,
      at,
      window
    };
  });
  const added: LegacyPanel[] = [];
  for (const panel of board.panels) {
    for (const part of panel.parts) {
      if (part.kind !== 'action:layers' || removed.has(part.id) || part[partData]?.invalid) {
        continue;
      }

      removed.add(part.id);
      const { origin } = panelFrame(pitch, panel, view);
      added.push({
        id: `${part.id}-window`,
        at: {
          x: (origin.x + part.cell.column * pitch) / view.width,
          y: (origin.y + part.cell.row * pitch) / view.height
        },
        parts: layersKit.parts.map((child) => ({ ...child, id: `${part.id}-${child.id}` })),
        window: { name: 'Layers' }
      });
    }
  }

  return {
    ...board,
    panels: [
      ...converted.flatMap((panel) => {
        const parts = closeOpenerGaps(panel.parts, removed);
        return parts.length || parts.length === panel.parts.length || panel.window || panel.bench
          ? [{ ...panel, parts }]
          : [];
      }),
      ...added
    ]
  };
}

/** Removes openers and shifts parts entirely within their row bands left when the whole shift avoids overlaps. */
function closeOpenerGaps(parts: Part[], removed: ReadonlySet<string>) {
  let remaining = [...parts];
  const openers = parts.filter((part) => removed.has(part.id)).sort((a, b) => b.cell.column - a.cell.column);
  for (const opener of openers) {
    remaining = remaining.filter((part) => part.id !== opener.id);
    const shifted = remaining.map((part) =>
      part.cell.column >= opener.cell.column + opener.span.columns &&
      part.cell.row >= opener.cell.row &&
      part.cell.row + part.span.rows <= opener.cell.row + opener.span.rows
        ? { ...part, cell: { ...part.cell, column: part.cell.column - opener.span.columns } }
        : part
    );
    const safe = shifted.every(
      (part, index) =>
        part === remaining[index] ||
        shifted.every(
          (other) =>
            part.id === other.id ||
            part.cell.column >= other.cell.column + other.span.columns ||
            other.cell.column >= part.cell.column + part.span.columns ||
            part.cell.row >= other.cell.row + other.span.rows ||
            other.cell.row >= part.cell.row + part.span.rows
        )
    );
    if (safe) {
      remaining = shifted;
    }
  }

  return remaining;
}

/** Migration output shared by board panels and kit-owned panels. */
type OwnedPanel = Pick<LegacyPanel, 'owner' | 'parts' | 'window' | 'offset'> & { owner: string };

const currentVersion = 5;

/** Version 4 used a 36px handle when converting cell-origin positions into stored top-left positions. */
function legacyFrame(panel: LegacyPanel) {
  const frame = frameAt(pitch, { ...panel, floating: undefined }, { x: 0, y: 0 });
  return {
    ...frame,
    rect: { ...frame.rect, top: frame.rect.top - (panel.window ? 36 : 0) }
  };
}

const panelSchema = z.looseObject({
  id: z.string(),
  at: z.looseObject({ x: z.number(), y: z.number() }),
  parts: z.array(storedPart),
  owner: z.string().optional(),
  dock: z.enum(['left', 'right']).optional(),
  dockY: z.number().optional(),
  attachment: z
    .looseObject({
      target: z.string(),
      side: z.enum(['left', 'right', 'top', 'bottom']),
      along: z.number().min(0).max(1),
      sourcePart: z.string().optional(),
      targetPart: z.string().optional()
    })
    .optional(),
  floating: z.literal(true).optional(),
  pen: z.literal(true).optional(),
  removeWhenEmpty: z.literal(true).optional(),
  offset: z.looseObject({ column: z.number().int(), row: z.number().int() }).optional(),
  bench: z.literal(true).optional()
});

function finiteOr(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

const cellSchema = z.looseObject({ column: z.number().int(), row: z.number().int() });
const spanSchema = z.looseObject({ columns: z.number().int().min(1), rows: z.number().int().min(1) });
const placementSchema = z.union([
  z.looseObject({
    corner: z.enum(['TL', 'TR', 'BL', 'BR']),
    column: z.number().int().nonnegative(),
    row: z.number().int().nonnegative()
  }),
  z.looseObject({
    at: z.looseObject({ x: z.number(), y: z.number() }),
    column: z.number().int().optional(),
    row: z.number().int().optional()
  })
]);
const partSchema = z.looseObject({
  id: z.string(),
  kind: z.string(),
  cell: cellSchema,
  span: spanSchema,
  placement: placementSchema.optional(),
  cardSpan: spanSchema.transform(clampSpan).optional().catch(undefined),
  looks: z.record(z.string(), z.string()).optional().catch(undefined)
});

function clampSpan(span: Part['span']) {
  return { ...span, columns: Math.min(maxSpan, span.columns), rows: Math.min(maxSpan, span.rows) };
}

/** Keeps opaque records intact while carrying deliberate identity and layout edits across reloads. */
function preserveRecord(_key: string, value: unknown): unknown {
  if (value && typeof value === 'object' && opaqueData in value) {
    return value[opaqueData];
  }

  if (value && typeof value === 'object' && panelData in value) {
    return repairedRecord(value as Panel);
  }

  const part = value as Part | null;

  if (!part || typeof part !== 'object' || !part[partData]) {
    return value;
  }

  const stored = part[partData]!;
  const record = stored.record;

  if (!stored.invalid) {
    return { ...(record as object), ...part };
  }

  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    return record;
  }

  return {
    ...record,
    ...(part.placement !== undefined || ('placement' in record && placementSchema.safeParse(record.placement).success)
      ? { placement: part.placement }
      : {}),
    ...(('id' in record && typeof record.id === 'string') || part.id !== stored.initial?.id ? { id: part.id } : {}),
    ...(('cell' in record && cellSchema.safeParse(record.cell).success) ||
    part.cell.column !== stored.initial?.cell.column ||
    part.cell.row !== stored.initial?.cell.row
      ? { cell: part.cell }
      : {}),
    ...(('span' in record && spanSchema.safeParse(record.span).success) ||
    part.span.columns !== stored.initial?.span.columns ||
    part.span.rows !== stored.initial?.span.rows
      ? { span: part.span }
      : {})
  };
}

/**
 * A repaired panel as stored: its readable fields as they are now, and each repaired field the user left as it was
 * loaded put back as stored, so a field this version cannot read survives a save.
 */
function repairedRecord(panel: Panel) {
  const { record, repaired, initial } = panel[panelData]!;
  const current: Record<string, unknown> = { ...panel };
  const original: Record<string, unknown> = record !== null && typeof record === 'object' ? { ...record } : {};
  const unchanged = (key: string) => JSON.stringify(current[key]) === JSON.stringify(initial[key]);

  if (Object.keys(original).length === 0 && Object.keys(initial).every(unchanged)) {
    return record;
  }

  for (const key of repaired) {
    if (!unchanged(key)) {
      continue;
    }

    if (key in original) {
      current[key] = original[key];
    } else {
      delete current[key];
    }
  }

  return current;
}

/** Ordered migrations apply equally to board plates, kit parts, and kit-owned plates. */
const migrations: { version: number; run: (part: Part) => { part: Part; owned: OwnedPanel[]; block?: Part[] } }[] = [
  {
    version: 2,
    run(part: Part) {
      if (part.kind !== 'color') {
        return { part, owned: [] };
      }

      const wheel = Object.values(part.looks ?? {}).some((look) => wheelIds.has(look)) || part.span.columns >= 5;
      if (wheel) {
        const looks = Object.fromEntries(Object.entries(part.looks ?? {}).filter(([, look]) => wheelIds.has(look)));
        return {
          part: { ...part, kind: 'color:wheel', looks: Object.keys(looks).length > 0 ? looks : undefined },
          owned: []
        };
      }

      return {
        part: { ...part, kind: 'color:swatch', looks: undefined },
        owned: [
          { owner: part.id, parts: swatchPanelParts.map((child) => ({ ...child, id: `${part.id}-${child.id}` })) }
        ]
      };
    }
  },
  {
    version: 3,
    run(part: Part) {
      if (part.kind !== 'action:layers') {
        return { part, owned: [] };
      }

      const children = layersKit.parts.map((child) => ({ ...child, id: `${part.id}-${child.id}` }));
      const look = part.looks?.[`${part.span.columns}x${part.span.rows}`];
      const inline = look === 'panel' || (!look && part.span.columns >= 7 && part.span.rows >= 8);
      if (inline) {
        // The first replacement retains the old identity and unknown persisted fields.
        children[0] = { ...part, ...children[0]!, id: part.id };
        return { part, owned: [], block: children };
      }

      return {
        part: { ...part, looks: undefined },
        owned: [{ owner: part.id, parts: children, window: { name: layersKit.name } }]
      };
    }
  }
];

const wheelIds = new Set(['disc', 'triangle', 'wheel', 'coolorus']);

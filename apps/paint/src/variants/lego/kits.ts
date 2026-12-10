import { z } from 'zod';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import { fromOrigin, newId, type Board, type Panel, type Part } from './board';
import { layersKit } from './layersKit';
import {
  createPartStorage,
  migrateFloating,
  migrateParts,
  migrateWindows,
  opaqueData,
  storedPart
} from './partStorage';
import { swatchPanelParts } from './swatchPanelParts';

/**
 * Kits: panels kept to be used again. A kit is a set of parts as they lay on a panel, with the panels of the swatches
 * among them; dropped on the drawing it becomes a panel of its own, dropped on a panel its parts join it as one block
 * (see `placeBlock`), and each part stays a part of its own, to move, size or put away. The box offers the ready kits
 * and the ones the user saved.
 */
export type Kit = {
  id: string;
  name: string;
  /** Present only on broken kits, which retain their original record until explicitly removed. */
  [opaqueData]?: unknown;
  /** The parts, their cells counted from the kit's top-left at (0, 0). */
  parts: Part[];
  /**
   * The panels of swatches among the parts, by the owner's id in the kit; owners may lie in other owned panels.
   * Folders retain their offsets. Legacy opener panels become floating entries without an owner.
   */
  owned: (Pick<Panel, 'parts' | 'offset' | 'floating' | 'owner'> & { at?: Panel['at'] })[];
  /** A kit saved from a floating panel keeps its grip when placed on bare drawing. */
  floating?: Panel['floating'];
};

/** The kits on this device, ready ones first. `onSavingError` reports refused or failed local saves. */
export function createKits(onSavingError?: (message: string) => void) {
  const storage = createPartStorage('paint.lego.kits', 'kits', [], read, onSavingError);
  const userKits = createTransactionalStore<{ saved: Kit[] }>({ saved: storage.initial }, { shallow: true });
  /** The user's kits: as saved so far in commands, as published in tracking scopes. */
  const saved = () => userKits.read((s) => s.saved);
  /** Replaces the user's kits with `change` of the last saved ones, builds on every earlier change of the event. */
  const update = (change: (kits: readonly Kit[]) => Kit[]) => {
    const next = userKits.transact((draft) => {
      const kits = change(draft.saved);
      draft.saved = kits;

      return kits;
    });
    storage.write(next);
  };

  return {
    /** Every kit, the ready ones first. */
    kits: () => [...readyKits, ...saved()],
    /**
     * The kit, ready or the user's, of just these `parts` laid out the same way and with the same `floating` grip, if
     * there is one; see `sameLayout`. Like `saved`, it sees a kit saved earlier in the same event outside tracking
     * scopes and reads the published kits, subscribing, inside them.
     */
    findSame(parts: readonly Part[], floating?: Panel['floating']) {
      const layout = sameLayout(parts);
      return [...readyKits, ...saved()].find(
        (kit) => !(opaqueData in kit) && sameLayout(kit.parts) === layout && kit.floating === floating
      );
    },
    /** Whether kit `id` is the user's, which they may delete. */
    isSaved: (id: string) => saved().some((kit) => kit.id === id),
    /** Keeps `panel` of `board`, with the panels of its swatches, as a kit named `name`; returns the new kit. */
    save(board: Board, panel: Panel, name: string) {
      const kit = kitOf(board, panel, name);
      update((kits) => [...kits, kit]);
      return kit;
    },
    remove(id: string) {
      update((kits) => kits.filter((kit) => kit.id !== id));
    },
    /** Renames a readable kit; broken kits keep their original record until removed. */
    rename(id: string, name: string) {
      update((kits) => kits.map((kit) => (kit.id === id && !(opaqueData in kit) ? { ...kit, name } : kit)));
    },
    /** `name`, or with the first number after it that no kit of the user's has. */
    uniqueName(name: string) {
      const names = new Set(saved().map((kit) => kit.name));
      let unique = name;
      for (let number = 2; names.has(unique); number += 1) {
        unique = `${name} ${number}`;
      }

      return unique;
    }
  };
}

/**
 * A fresh copy of `kit` to place: every part gets a new id, so a kit can be placed again and again, with the owned
 * panels, ready to join a board, re-pointed at the new owners. Cells stay as in the kit. Floating panels start
 * at the drop point.
 */
export function unpackKit(kit: Pick<Kit, 'parts' | 'owned' | 'floating'>) {
  const ids = new Map<string, string>();
  const renew = (parts: readonly Part[]) =>
    parts.map((part) => {
      const id = newId('part');
      ids.set(part.id, id);
      return { ...part, id };
    });
  const parts = renew(kit.parts);
  const owned = kit.owned.map((entry) => ({ ...entry, parts: renew(entry.parts) }));
  const panels: Panel[] = owned.flatMap((entry) => {
    const owner = entry.owner && ids.get(entry.owner);
    return owner || (entry.owner === undefined && entry.floating)
      ? [
          {
            ...entry,
            id: newId('panel'),
            owner: owner || undefined,
            parts: entry.parts,
            offset: entry.floating ? undefined : entry.offset,
            floating: entry.floating,
            at: entry.floating ? { x: 0, y: 0 } : (entry.at ?? { x: 0, y: 0 })
          }
        ]
      : [];
  });

  return { parts, panels, floating: kit.floating };
}

/**
 * `parts` as a key that two sets of parts share when they are the same kinds and looks in the same sizes, laid out
 * the same way whatever their ids or where they lie.
 */
export function sameLayout(parts: readonly Part[]) {
  return fromOrigin(parts)
    .map((part) => {
      const looks = Object.entries(part.looks ?? {}).sort(([a], [b]) => a.localeCompare(b));
      return `${part.kind}@${part.cell.column},${part.cell.row}:${part.span.columns}x${part.span.rows}${JSON.stringify(looks)}`;
    })
    .sort()
    .join('|');
}

/** `panel` of `board` as a kit, its cells counted from its top-left, with the panels its swatches own, nested too. */
export function kitOf(board: Board, panel: Panel, name: string): Kit {
  const owned: Kit['owned'] = [];
  const collect = (parts: readonly Part[]) => {
    for (const part of parts) {
      const own = board.panels.find((candidate) => candidate.owner === part.id);
      if (own && !owned.some((entry) => entry.owner === part.id)) {
        owned.push({
          owner: part.id,
          parts: own.parts,
          offset: own.offset,
          at: own.at
        });
        collect(own.parts);
      }
    }
  };
  collect(panel.parts);

  return {
    id: newId('kit'),
    name,
    parts: fromOrigin(panel.parts),
    owned,
    floating: panel.floating
  };
}

/** A part for the ready kits, with the look chosen at its own size when given. */
const part = (id: string, kind: string, column: number, row: number, columns: number, rows: number, look?: string) => ({
  id,
  kind,
  cell: { column, row },
  span: { columns, rows },
  looks: look ? { [`${columns}x${rows}`]: look } : undefined
});

/**
 * The ready kits, each one of the library's color panels taken apart: Procreate's Colors (the pair, the Classic
 * square and sliders, history and palette), the OKLCH wheel (disk, lightness, harmony, gamut mask), the Desktop
 * color panel (pair and hex, the triangle, H/S/V numbers, history), and the panel a new swatch opens. They are
 * composed for a 28 px cell, each named part as long as its name needs.
 */
const readyKits: Kit[] = [
  {
    id: 'ready:layers-strip',
    name: 'Layers strip',
    parts: [part('strip', 'layers:strip', 0, 0, 2, 8)],
    owned: []
  },
  {
    id: 'ready:layers-button',
    name: 'Layers button',
    parts: [part('opener', 'layers:opener', 0, 0, 2, 2)],
    owned: [{ owner: 'opener', parts: [part('strip', 'layers:strip', 0, 0, 2, 8)] }]
  },
  layersKit,
  { id: 'ready:swatch-panel', name: 'Color panel', parts: swatchPanelParts, owned: [] },
  {
    id: 'ready:procreate-colors',
    name: 'Procreate Colors',
    parts: [
      part('pair', 'color:pair', 0, 0, 3, 1),
      part('hex', 'color:hex', 3, 0, 3, 1),
      part('square', 'color:wheel', 0, 1, 6, 5, 'square'),
      part('hue', 'value:hue', 0, 6, 6, 1),
      part('saturation', 'value:saturation', 0, 7, 6, 1),
      part('brightness', 'value:brightness', 0, 8, 6, 1),
      part('history', 'color:history', 0, 9, 6, 2),
      part('palette', 'color:palette', 0, 11, 6, 3),
      part('mixing', 'action:mixing', 0, 14, 6, 1)
    ],
    owned: []
  },
  {
    id: 'ready:oklch-wheel',
    name: 'OKLCH wheel',
    parts: [
      part('disk', 'color:wheel', 0, 0, 6, 6, 'wheel'),
      part('lightness', 'value:lightness', 0, 6, 6, 1),
      part('harmony', 'color:harmony', 0, 7, 6, 1),
      part('mask', 'color:mask', 0, 8, 6, 1)
    ],
    owned: []
  },
  {
    id: 'ready:desktop-color',
    name: 'Desktop color',
    parts: [
      part('pair', 'color:pair', 0, 0, 5, 1),
      part('hex', 'color:hex', 5, 0, 4, 1),
      part('triangle', 'color:wheel', 0, 1, 9, 7, 'triangle'),
      part('hue', 'value:hue', 0, 8, 3, 1, 'number'),
      part('saturation', 'value:saturation', 3, 8, 3, 1, 'number'),
      part('brightness', 'value:brightness', 6, 8, 3, 1, 'number'),
      part('history', 'color:history', 0, 9, 9, 1)
    ],
    owned: []
  }
];

const kitSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  parts: z.array(storedPart),
  floating: z.literal(true).optional(),
  owned: z.array(
    z.looseObject({
      owner: z.string().optional(),
      floating: z.literal(true).optional(),
      at: z.looseObject({ x: z.number(), y: z.number() }).optional(),
      parts: z.array(storedPart),
      offset: z.looseObject({ column: z.number().int(), row: z.number().int() }).optional()
    })
  )
});

/** Migrates every kit and its owned panels with the same part migrations as the board. */
function read(data: unknown, version: number): Kit[] {
  return z
    .array(z.unknown())
    .parse(data)
    .map((record) => {
      const parsed = kitSchema.safeParse(record);

      if (!parsed.success) {
        const fields = record !== null && typeof record === 'object' ? record : {};

        return {
          id: 'id' in fields && typeof fields.id === 'string' ? fields.id : newId('missing-kit'),
          name: 'name' in fields && typeof fields.name === 'string' ? fields.name : 'Missing kit',
          parts: [],
          owned: [],
          [opaqueData]: record
        };
      }

      const kit = parsed.data;
      const added: Kit['owned'] = [];
      const migrate = (parts: Part[]) => {
        const result = migrateParts(parts, version);
        added.push(...result.owned);
        return result.parts;
      };
      const parts = migrate(kit.parts);
      const owned = kit.owned.map((entry) => ({ ...entry, parts: migrate(entry.parts) }));

      if (version >= 4) {
        const current = { ...kit, parts, owned: [...owned, ...added] };
        return version < 5 ? { ...migrateFloating(current), owned: current.owned.map(migrateFloating) } : current;
      }

      return migrateKitWindows(kit, parts, owned, added, version);
    });
}

/** Converts legacy opener kits to floating compositions and retains unknown fields. */
function migrateKitWindows(kit: Kit, parts: Part[], owned: Kit['owned'], added: Kit['owned'], version: number): Kit {
  const entries = [...owned, ...added.filter((entry) => !owned.some((panel) => panel.owner === entry.owner))];
  const root = { ...kit, id: kit.id, at: { x: 0, y: 0 }, parts };
  const migrated = migrateWindows(
    {
      panels: [
        root,
        ...entries.map((entry, index) => ({
          ...entry,
          id: `${kit.id}-owned-${index}`,
          at: entry.at ?? { x: 0, y: 0 }
        }))
      ]
    },
    version
  );
  const main = migrated.panels.find((panel) => panel.id === kit.id);
  const remaining = migrated.panels.filter((panel) => panel.id !== kit.id);
  // A kit consisting only of an opener becomes the floating composition itself.
  const free = remaining.filter((panel) => panel.floating && panel.owner === undefined);
  const single = !main && free.length === 1 ? free[0] : undefined;
  const composition = single ?? main;
  const fields = Object.fromEntries(
    Object.entries(single ?? root).filter(
      ([key]) => !['id', 'at', 'parts', 'floating', 'window', 'owned', 'name'].includes(key)
    )
  );
  return {
    ...migrateFloating(kit),
    ...fields,
    parts: composition?.parts ?? [],
    floating: composition?.floating,
    owned: remaining
      .filter((panel) => panel !== single)
      .map(({ id, at, ...entry }) => ({
        ...entry,
        ...(!entry.floating && entries.find((_entry, index) => id === `${kit.id}-owned-${index}`)?.at ? { at } : {}),
        floating: entry.floating
      }))
  };
}

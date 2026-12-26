import type { BrushPreset } from './brushPresets';

/** One subgroup section inside a root brush set; `path` is empty for brushes directly in the root set. */
export type BrushGroupSection = {
  /** Subgroup path beneath the root group (`[]` for ungrouped root brushes). */
  path: readonly string[];
  /** Display label (`'Drawing Box'` or `'Drawing Box / Pencils'`); empty string for root-level brushes. */
  label: string;
  /** Presets in this section, in library order. */
  presets: BrushPreset[];
};

/** One root set of the Brush Library's left column. */
export type BrushSet = {
  /** Stable identifier: `'favorites'`, `'recent'`, `'basic'`, `'mine'`, or `'group:<rootName>'`. */
  id: string;
  /** Structural kind of the set; `'group'` sets represent imported brush packs and may be deleted as a whole. */
  kind: 'favorites' | 'recent' | 'basic' | 'mine' | 'group';
  /** Display name shown in the left column and back header. */
  name: string;
  /** All presets in this set (flattened across sections), used for counts and active-set lookup. */
  presets: BrushPreset[];
  /** Subgroup sections rendered in the right column; one section with `label: ''` when there are no subgroups. */
  sections: BrushGroupSection[];
};

/**
 * The root group a user's brush belongs to: that of its `groupPath`, or the file an earlier version imported it from
 * without one, as "manga" for `abr:manga.abr#3`. Undefined for built-in brushes and those the user made in Paint.
 */
export function rootGroupOf(preset: Pick<BrushPreset, 'builtIn' | 'groupPath' | 'source'>): string | undefined {
  return preset.builtIn ? undefined : preset.groupPath?.[0] ?? /^abr:(.+?)(?:\.abr)?#\d+$/i.exec(preset.source ?? '')?.[1];
}

/**
 * Brushes imported more than once from one file and not changed since, each by the one shown for all of them: the first
 * with a group, else the first. A brush without a copy, and the one shown, are not in it.
 */
export function brushCopies(presets: readonly BrushPreset[]): ReadonlyMap<string, string> {
  const known = copiesOf.get(presets);
  if (known) {
    return known;
  }

  const bySource = new Map<string, BrushPreset[]>();
  for (const preset of presets) {
    if (preset.source && !preset.builtIn) {
      const same = bySource.get(preset.source);
      if (same) {
        same.push(preset);
      } else {
        bySource.set(preset.source, [preset]);
      }
    }
  }

  const copies = new Map<string, string>();
  for (const same of bySource.values()) {
    const shown: BrushPreset[] = [];
    for (const preset of same.length > 1 ? same.toSorted((a, b) => Number(!a.groupPath) - Number(!b.groupPath)) : []) {
      const twin = shown.find(({ name, settings }) => name === preset.name && sameValue(settings, preset.settings));
      if (twin) {
        copies.set(preset.id, twin.id);
      } else {
        shown.push(preset);
      }
    }
  }

  copiesOf.set(presets, copies);
  return copies;
}

/** The library answers with one array until a brush changes, and comparing hundreds of brushes takes a few milliseconds. */
const copiesOf = new WeakMap<readonly BrushPreset[], ReadonlyMap<string, string>>();

/** Whether two values of plain settings are the same, field by field. */
function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return Object.is(a, b);
  }

  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
  );
}

/** Stable set id for a root group named `name`. */
export function rootGroupId(name: string) {
  return `group:${name}`;
}

/**
 * The Brush Library's root sets in left-column order: the brushes the user starred, recently used brushes, built-in brushes, each distinct root
 * group (`rootGroupOf`) in order of appearance with its nested subgroups as sections, and finally the user's own
 * brushes (`My brushes`), those saved in Paint. Empty sets are omitted except `Basic`.
 */
export function brushSets(
  presets: readonly BrushPreset[],
  recent: readonly string[],
  favorites: readonly string[] = []
): BrushSet[] {
  const byId = new Map(presets.map((preset) => [preset.id, preset]));
  const recentPresets = recent.flatMap((id) => byId.get(id) ?? []);
  const builtIn = presets.filter((preset) => preset.builtIn);
  const grouped = new Map<string, BrushPreset[]>();
  const mine: BrushPreset[] = [];

  for (const preset of presets) {
    if (preset.builtIn) {
      continue;
    }

    const root = rootGroupOf(preset);
    if (root) {
      const bucket = grouped.get(root);
      if (bucket) {
        bucket.push(preset);
      } else {
        grouped.set(root, [preset]);
      }
    } else {
      mine.push(preset);
    }
  }

  const sets: BrushSet[] = [];
  const starred = favorites.flatMap((id) => byId.get(id) ?? []);
  if (starred.length > 0) {
    sets.push(flatSet('favorites', 'favorites', 'Favorites', starred));
  }

  if (recentPresets.length > 0) {
    sets.push(flatSet('recent', 'recent', 'Recent', recentPresets));
  }

  sets.push(flatSet('basic', 'basic', 'Basic', builtIn));

  for (const [root, members] of grouped) {
    sets.push({
      id: rootGroupId(root),
      kind: 'group',
      name: root,
      presets: members,
      sections: buildSections(members)
    });
  }

  if (mine.length > 0) {
    sets.push(flatSet('mine', 'mine', 'My brushes', mine));
  }

  return sets;
}

/** The root set to show first: the set `preset` belongs to, rather than Favorites or Recent, or `Basic`. */
export function setOf(sets: readonly BrushSet[], preset: string): string {
  const holding = sets.find((set) => set.kind !== 'favorites' && set.kind !== 'recent' && set.presets.some((candidate) => candidate.id === preset));
  return holding?.id ?? 'basic';
}

/** The preset `by` places after `preset` as its set lists them (see {@link setOf}), going round at its ends. */
export function brushAfter(presets: readonly BrushPreset[], preset: string, by: number): string {
  const copies = brushCopies(presets);
  const from = copies.get(preset) ?? preset;
  const sets = brushSets(presets.filter(({ id }) => !copies.has(id)), []);
  const { sections } = sets.find(({ id }) => id === setOf(sets, from))!;
  const ids = sections
    .flatMap((section) => section.presets)
    .filter(({ id, unavailable }) => !unavailable || id === from)
    .map(({ id }) => id);
  const length = ids.length || 1;
  return ids[(((ids.indexOf(from) + by) % length) + length) % length] ?? preset;
}

function flatSet(id: string, kind: BrushSet['kind'], name: string, presets: BrushPreset[]): BrushSet {
  return {
    id,
    kind,
    name,
    presets,
    sections: [{ path: [], label: '', presets }]
  };
}

/** Groups a root set's presets by their subgroup path (`groupPath.slice(1)`), preserving first-seen section order. */
function buildSections(presets: readonly BrushPreset[]): BrushGroupSection[] {
  const byKey = new Map<string, BrushGroupSection>();
  for (const preset of presets) {
    const sub = preset.groupPath?.slice(1) ?? [];
    const label = sub.join(' / ');
    let section = byKey.get(label);
    if (!section) {
      section = { path: sub, label, presets: [] };
      byKey.set(label, section);
    }

    section.presets.push(preset);
  }

  return [...byKey.values()];
}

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

/** Stable set id for a root group named `name`. */
export function rootGroupId(name: string) {
  return `group:${name}`;
}

/**
 * The Brush Library's root sets in left-column order: the brushes the user starred, recently used brushes, built-in brushes, each distinct root
 * group (`groupPath[0]`) in order of appearance with its nested subgroups as sections, and finally the user's own
 * ungrouped brushes (`My brushes`). Empty sets are omitted except `Basic`.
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

    const root = preset.groupPath?.[0];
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
  const sets = brushSets(presets, []);
  const { sections } = sets.find(({ id }) => id === setOf(sets, preset))!;
  const ids = sections
    .flatMap((section) => section.presets)
    .filter(({ id, unavailable }) => !unavailable || id === preset)
    .map(({ id }) => id);
  const length = ids.length || 1;
  return ids[(((ids.indexOf(preset) + by) % length) + length) % length] ?? preset;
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

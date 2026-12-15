import { record } from '@app-game/abr-brush/form';
import type { BrushAsset } from '@app-game/abr-brush/library';
import { defaultBrush, type Brush } from '@app-game/paint-core/brush';

import { ribbonBrush, ribbonSettings } from '@app-game/paint-core/composition/ribbonBrushEngine';
import { readNativePreset } from './nativeDocument';

/**
 * A named brush: its engine and the settings groups it carries, and the ids of the images its engine needs. The images
 * themselves load separately, only when the preset is used; see `BrushLibrary.resources`. Choosing a preset replaces
 * only the included groups; the brush keeps its current values for the others.
 */
export type BrushPreset = {
  id: string;
  name: string;
  /** Values of the included groups. `tip` is always included; a missing `engine` selects the round brush. */
  settings: Partial<Brush>;
  /** Reason a retained legacy preset cannot be selected. */
  unavailable?: string;
  /** Ids of the tip, texture and dual-brush images that the engine settings refer to; uploaded before use. */
  resourceIds: readonly string[];
  /** Identifies an imported original, such as an ABR brush; importing the same original again replaces the preset. */
  source?: string;
  /** Folder path within the brush library: root group first, followed by any nested subgroup names. */
  groupPath?: readonly string[];
  /** Legacy import retained for rollback and editing if conversion fails. */
  abrSource?: BrushAsset;
  /**
   * The brush's editable document where its settings alone cannot carry it: Photoshop presets, sampled Paint brushes,
   * and round brushes with Photoshop groups, switched on (drawn by the ABR renderer) or dormant (drawn round).
   */
  abrDocument?: string;
  /** Saved native brush document. Settings are its runtime projection and legacy fallback. */
  nativeDocument?: string;
  assetIds?: readonly string[];
  /** Single-brush manifest and opaque companions retained on Photoshop archive import. */
  abrArchive?: Pick<NonNullable<BrushPreset['paintbrush']>, 'file' | 'manifest' | 'entries'>;
  /** Ships with Paint: not stored, and cannot be renamed, overwritten or deleted. */
  builtIn?: boolean;
  /** Original file data retained across native edits. */
  paintbrush?: import('./paintbrushFile').RetainedBrush;
  /** Source preset identity for a saved copy. */
  derivedFrom?: string;
};

/**
 * Brush settings a preset can carry, by group. The user chooses groups when saving a preset; `tip` is always saved.
 * The engine and the brush `tool` identify the tip and are never edited on the fly.
 */
export const presetGroups = {
  tip: ['engine', 'tool', 'hardness', 'spacing'],
  size: ['size'],
  opacity: ['opacity', 'flow'],
  stroke: ['stroke', 'pressureSize', 'pressureFlow'],
  color: ['color', 'backgroundColor'],
  mixing: ['mixing']
} as const satisfies Record<string, readonly (keyof Brush)[]>;

/** A settings group of {@link presetGroups}. */
export type PresetGroup = keyof typeof presetGroups;

/** Groups saved by default: everything except colors, which stay with the user rather than the brush. */
export const defaultPresetGroups: readonly PresetGroup[] = ['tip', 'size', 'opacity', 'stroke', 'mixing'];

/** Copies the values of `groups` from `brush` into preset settings; the `tip` group is always included. */
export function presetSettings(brush: Brush, groups: readonly PresetGroup[]): Partial<Brush> {
  const keys = new Set<keyof Brush>(presetGroups.tip);
  for (const group of groups) {
    for (const key of presetGroups[group]) {
      keys.add(key);
    }
  }

  const settings: Partial<Brush> = {};
  for (const key of keys) {
    if (brush[key] !== undefined) {
      Object.assign(settings, { [key]: structuredClone(brush[key]) });
    }
  }

  return settings;
}

/**
 * Settings of `brush` that differ from the preset's saved values, limited to the groups the preset includes. `skip`
 * excludes keys the brush does not take from presets, such as the size while sizes are shared.
 */
export function presetChanges(preset: BrushPreset, brush: Brush, skip: readonly (keyof Brush)[] = []): Partial<Brush> {
  const changes: Partial<Brush> = {};
  const editableNib = brush.engine?.id === 'ribbon' && preset.settings.engine?.id === 'ribbon';
  for (const key of Object.keys(preset.settings) as (keyof Brush)[]) {
    if (
      key === 'tool' ||
      (key === 'engine' && !editableNib) ||
      skip.includes(key) ||
      sameValue(brush[key], preset.settings[key])
    ) {
      continue;
    }

    Object.assign(changes, { [key]: structuredClone(brush[key]) });
  }

  return changes;
}

/**
 * Applies a preset to the brush of a tool: the preset's engine and tool, its saved settings with the user's changes
 * on top, and the brush's current values for groups the preset does not include. `skip` keeps the brush's own values
 * for the listed keys.
 */
export function applyPreset(
  brush: Brush,
  preset: BrushPreset,
  changes: Partial<Brush> = {},
  skip: readonly (keyof Brush)[] = []
): Brush {
  const next: Brush = { ...brush, ...structuredClone(preset.settings), ...structuredClone(changes) };
  for (const key of skip) {
    Object.assign(next, { [key]: brush[key] });
  }

  next.engine = preset.settings.engine;
  if (next.engine?.id === 'ribbon' && changes.engine?.id === 'ribbon') {
    const nib = ribbonSettings.safeParse(changes.engine.settings);
    if (nib.success) {
      next.engine = ribbonBrush.select(nib.data);
    }
  }
  next.tool = preset.settings.tool ?? 'brush';
  return next;
}

/**
 * Whether `preset` erases rather than paints: an eraser of Paint's own brushes, as the built-in Eraser, or a
 * Photoshop Eraser Tool preset. Such a preset belongs to the eraser tool.
 */
export function presetErases(preset: Pick<BrushPreset, 'settings'>) {
  if (preset.settings.tool === 'eraser') {
    return true;
  }

  const engine = preset.settings.engine;
  return engine?.id === 'abr' && record(record(record(engine.settings).values).tool).type === 'ErTl';
}

/** Presets that ship with Paint, before the user's own presets. */
export const builtInPresets: readonly BrushPreset[] = [
  starterPreset('builtin:soft-round', 'Soft round', {}),
  starterPreset('builtin:hard-ink', 'Hard ink', {
    size: 10,
    hardness: 1,
    spacing: 0.05,
    flow: 1,
    opacity: 1,
    pressureSize: true,
    pressureFlow: false,
    stroke: { mode: 'stabilizer', normal: 0, smooth: 0, stabilizer: 10, catchUp: true }
  }),
  starterPreset('builtin:pencil', 'Pencil', {
    size: 7,
    hardness: 0.85,
    spacing: 0.08,
    flow: 0.45,
    opacity: 0.85,
    pressureSize: true,
    pressureFlow: true
  }),
  starterPreset('builtin:marker', 'Marker', {
    size: 28,
    hardness: 0.95,
    spacing: 0.06,
    flow: 1,
    opacity: 0.65,
    pressureSize: false,
    pressureFlow: false,
    mixing: 'classic'
  }),
  starterPreset('builtin:soft-shader', 'Soft shader', {
    size: 56,
    hardness: 0.25,
    spacing: 0.1,
    flow: 0.22,
    opacity: 1,
    pressureSize: true,
    pressureFlow: true
  }),
  starterPreset('builtin:airbrush', 'Airbrush', {
    size: 88,
    hardness: 0,
    spacing: 0.08,
    flow: 0.12,
    opacity: 0.85,
    pressureSize: false,
    pressureFlow: true
  }),
  starterPreset('builtin:eraser', 'Eraser', { tool: 'eraser' }),
  starterPreset('builtin:hard-eraser', 'Hard eraser', {
    tool: 'eraser',
    size: 24,
    hardness: 1,
    spacing: 0.06,
    flow: 1,
    opacity: 1,
    pressureSize: false,
    pressureFlow: false
  }),
  readNativePreset({
    id: 'builtin:ribbon',
    name: 'Ribbon ink',
    settings: presetSettings(
      {
        ...defaultBrush(),
        engine: ribbonBrush.select({ nibAngle: -35, nibAspect: 0.15 })
      },
      defaultPresetGroups
    ),
    resourceIds: [],
    builtIn: true
  })
];

/** Builds a built-in native round preset over {@link defaultBrush} using {@link defaultPresetGroups}. */
function starterPreset(id: string, name: string, overrides: Partial<Brush>): BrushPreset {
  return readNativePreset({
    id,
    name,
    settings: presetSettings({ ...defaultBrush(), ...overrides }, defaultPresetGroups),
    resourceIds: [],
    builtIn: true
  });
}

/** Structural equality of brush setting values: primitives, arrays and plain objects such as stroke settings. */
function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }

  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
    return false;
  }

  if (Array.isArray(left) !== Array.isArray(right)) {
    return false;
  }

  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) => sameValue((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]))
  );
}

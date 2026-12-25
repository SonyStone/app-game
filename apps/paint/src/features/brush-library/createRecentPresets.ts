import { createEffect, createMemo, type Accessor } from 'solid-js';
import type { BrushLibrary } from './createBrushLibrary';
import { presetErases } from './brushPresets';
import { jsonSetting, settingsKeys, settingsStore } from '../../shared/settings/settingsStore';

/**
 * Brush presets in the order they were last used, newest first, remembered on this device. Every preset that
 * `current` reports is remembered. Storage failures leave the list working until the page closes. Must be created
 * within a Solid owner.
 */
export function createRecentPresets(options: {
  /** The preset in use; each new value moves to the front. */
  current: Accessor<string | undefined>;
  /** Whether a preset still exists; deleted presets are skipped. */
  exists: (id: string) => boolean;
}) {
  // Derived rather than set by an effect, so that a new preset and its place in the list show in the same frame.
  const ids = createMemo<string[]>((previous = settingsStore.read(entry)) => {
    const id = options.current();
    return id === undefined || id === previous[0]
      ? previous
      : [id, ...previous.filter((candidate) => candidate !== id)].slice(0, limit);
  });
  createEffect(
    ids,
    (next) => {
      settingsStore.write(entry, next);
    },
    { defer: true }
  );

  return {
    /** Up to `count` existing presets other than the current one, most recently used first. */
    recent: (count: number) =>
      ids()
        .filter((id) => id !== options.current() && options.exists(id))
        .slice(0, count)
  };
}

/** The brushes that paint used before the one in use, the latest first; erasing ones are not worth going back to. */
export function recentBrushes(
  recentPresets: Pick<ReturnType<typeof createRecentPresets>, 'recent'>,
  library: Pick<BrushLibrary, 'find'>
) {
  return recentPresets.recent(limit).filter((id) => {
    const preset = library.find(id);
    return preset !== undefined && !presetErases(preset);
  });
}

function read(stored: unknown): string[] {
  return Array.isArray(stored) ? stored.filter((id) => typeof id === 'string').slice(0, limit) : [];
}

/** Presets remembered; more than are shown, so deleted ones leave room. */
const limit = 8;

const entry = jsonSetting(settingsKeys.prefs.recentPresets, [], read);

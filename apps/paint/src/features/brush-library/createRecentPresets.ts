import { createEffect, untrack, type Accessor } from 'solid-js';
import { createImmediateSignal } from '../../shared/createImmediateSignal';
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
  const [ids, setIds, latestIds] = createImmediateSignal(settingsStore.read(entry));

  createEffect(options.current, (id) => {
    if (id === undefined) {
      return;
    }

    const next = [id, ...untrack(latestIds).filter((candidate) => candidate !== id)].slice(0, limit);
    setIds(next);
    settingsStore.write(entry, next);
  });

  return {
    /** Up to `count` existing presets other than the current one, most recently used first. */
    recent: (count: number) =>
      ids()
        .filter((id) => id !== options.current() && options.exists(id))
        .slice(0, count)
  };
}

function read(stored: unknown): string[] {
  return Array.isArray(stored) ? stored.filter((id) => typeof id === 'string').slice(0, limit) : [];
}

/** Presets remembered; more than are shown, so deleted ones leave room. */
const limit = 8;

const entry = jsonSetting(settingsKeys.prefs.recentPresets, [], read);

import { createStoredSettings } from '../../shared/createStoredSettings';
import { jsonSetting, settingsKeys } from '../../shared/settings/settingsStore';

/** Brush presets the user starred, in the order they were starred, remembered on this device. */
export function createFavoritePresets() {
  const { settings, current, update } = createStoredSettings(entry);

  return {
    /** The starred presets' ids; those of deleted presets stay and simply find no brush. Reactive. */
    ids: () => settings().ids,
    has: (id: string) => settings().ids.includes(id),
    /** Stars preset `id`, or takes its star away. */
    toggle(id: string) {
      const { ids } = current();
      update({ ids: ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id] });
    }
  };
}

const entry = jsonSetting<{ ids: readonly string[] }>(settingsKeys.prefs.favoritePresets, { ids: [] }, (stored) =>
  stored && typeof stored === 'object' && 'ids' in stored && Array.isArray(stored.ids)
    ? { ids: stored.ids.filter((id) => typeof id === 'string') }
    : undefined
);

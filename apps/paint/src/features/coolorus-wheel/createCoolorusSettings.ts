import { createStoredSettings } from '../../shared/createStoredSettings';
import { defaultCoolorusSettings, type CoolorusSettings } from './CoolorusWheel';
import { jsonSetting, settingsKeys } from '../../shared/settings/settingsStore';

/**
 * Session-owned picker preferences, persisted across reloads. Storage failures keep the current choices in memory.
 * Device state outside the operator and intent system: the picker writes it directly, never into undo history, an
 * intent tape or a replay.
 */
export function createCoolorusSettings() {
  const { current: settings, update } = createStoredSettings(entry);

  return {
    settings,
    /** Merges a partial choice immediately, including repeated updates in the same event. */
    update
  };
}

function read(parsed: unknown): CoolorusSettings {
  const stored = parsed as Partial<Record<keyof CoolorusSettings, unknown>>;
  return {
    hues: stored.hues === 'rgb' ? 'rgb' : defaultCoolorusSettings.hues,
    lockLightness:
      typeof stored.lockLightness === 'boolean' ? stored.lockLightness : defaultCoolorusSettings.lockLightness
  };
}

const entry = jsonSetting(settingsKeys.prefs.coolorus, { ...defaultCoolorusSettings }, read);

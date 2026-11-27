import { createStoredSettings } from '../../shared/createStoredSettings';
import { defaultCoolorusSettings, type CoolorusSettings } from './CoolorusWheel';

/** Session-owned picker preferences, persisted across reloads. Storage failures keep the current choices in memory. */
export function createCoolorusSettings() {
  const { current: settings, update } = createStoredSettings(key, read());

  return {
    settings,
    /** Merges a partial choice immediately, including repeated updates in the same event. */
    update
  };
}

function read(): CoolorusSettings {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<Record<keyof CoolorusSettings, unknown>>;
    return {
      hues: stored.hues === 'rgb' ? 'rgb' : defaultCoolorusSettings.hues,
      lockLightness:
        typeof stored.lockLightness === 'boolean' ? stored.lockLightness : defaultCoolorusSettings.lockLightness
    };
  } catch {
    return { ...defaultCoolorusSettings };
  }
}

const key = 'paint.coolorus';

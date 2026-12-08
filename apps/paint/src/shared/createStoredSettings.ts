import { createImmediateSignal } from './createImmediateSignal';
import { settingsStore, type Setting } from './settings/settingsStore';

/**
 * Loads a device setting into a session-owned signal. `update` merges a patch into the latest value, including
 * changes made earlier in the same event, then normalizes and remembers it when storage permits.
 */
export function createStoredSettings<T extends object>(entry: Setting<T>, normalize?: (next: T) => T) {
  const [settings, setSettings, current] = createImmediateSignal<T>(settingsStore.read(entry) as Exclude<T, Function>);

  const update = (patch: Partial<T>) => {
    const merged = { ...current(), ...patch };
    const next = normalize ? normalize(merged) : merged;
    setSettings(next);
    settingsStore.write(entry, next);
  };

  return { settings, current, update };
}

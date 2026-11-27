import { createImmediateSignal } from './createImmediateSignal';

/**
 * Settings kept in `localStorage` under `key` as JSON, starting from `initial` (usually what the caller read back from
 * that key). `settings` is the reactive accessor and `current` the immediate one of `createImmediateSignal`, so a
 * second `update` in the same event builds on the first. `update` merges `patch`, passes the result through
 * `normalize` when given, and stores it; storage failures keep the settings for this session.
 */
export function createStoredSettings<T extends object>(key: string, initial: T, normalize?: (next: T) => T) {
  const [settings, setSettings, current] = createImmediateSignal<T>(initial as Exclude<T, Function>);

  const update = (patch: Partial<T>) => {
    const merged = { ...current(), ...patch };
    const next = normalize ? normalize(merged) : merged;
    setSettings(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Keep the settings for this session.
    }
  };

  return { settings, current, update };
}

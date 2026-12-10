import { getObserver } from 'solid-js';
import { createTransactionalStore } from './createTransactionalStore';
import { settingsStore, type Setting } from './settings/settingsStore';

/**
 * Loads a device setting into a session-owned store. `update` merges a patch into the latest staged value, including
 * changes made earlier in the same event, then normalizes and remembers it when storage permits.
 */
export function createStoredSettings<T extends object>(entry: Setting<T>, normalize?: (next: T) => T) {
  const store = createTransactionalStore<{ value: T }>({ value: settingsStore.read(entry) }, { shallow: true });

  /** Reactive accessor for the stored value; updates on Solid's next flush. */
  const settings = () => store.state.value;
  /** Reads the latest staged value immediately outside tracking scopes, and subscribes inside tracking scopes. */
  const current = () => (getObserver() ? store.state.value : store.peek((s) => s.value));

  const update = (patch: Partial<T>) => {
    const next = store.transact((draft) => {
      const merged = { ...draft.value, ...patch };
      const normalized = normalize ? normalize(merged) : merged;
      draft.value = normalized;
      return normalized;
    });
    settingsStore.write(entry, next);
  };

  return { settings, current, update };
}

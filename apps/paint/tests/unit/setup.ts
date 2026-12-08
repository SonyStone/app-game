import { beforeEach, vi } from 'vitest';
import '../../src/shared/settings/settingsStore';

vi.mock(import('../../src/shared/settings/settingsStore'), async (importOriginal) => {
  const actual = await importOriginal();
  const createStore = () => actual.createSettingsStore(() => globalThis.localStorage);
  let store = createStore();

  // Each test gets a fresh session, including its overlay and migration state.
  beforeEach(() => {
    store = createStore();
  });

  return {
    ...actual,
    get settingsStore() {
      return store;
    }
  };
});

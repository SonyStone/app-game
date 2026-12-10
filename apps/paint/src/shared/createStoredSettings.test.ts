// @vitest-environment jsdom
import { createEffect, createRoot, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createStoredSettings } from './createStoredSettings';
import { jsonSetting, settingsKeys, settingsStorageName } from './settings/settingsStore';

type SampleSettings = { mode: 'a' | 'b'; count: number };

const entry = jsonSetting<SampleSettings>(
  settingsKeys.prefs.viewOptions,
  { mode: 'a', count: 1 },
  (parsed) => {
    const raw = parsed as Partial<Record<keyof SampleSettings, unknown>>;
    return {
      mode: raw.mode === 'b' ? 'b' : 'a',
      count: typeof raw.count === 'number' && Number.isFinite(raw.count) ? raw.count : 1
    };
  }
);

const storageName = settingsStorageName(entry.key);
const disposers: (() => void)[] = [];

afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  localStorage.clear();
  vi.restoreAllMocks();
});

it('composes same-turn patches, normalizes them, reads immediately via current(), and notifies reactive readers once', () => {
  const seenSettings: SampleSettings[] = [];
  const seenCurrent: SampleSettings[] = [];
  const stored = createRoot((dispose) => {
    disposers.push(dispose);
    const created = createStoredSettings(entry, (next) => ({
      ...next,
      count: Math.max(0, Math.min(10, next.count))
    }));
    createEffect(
      () => created.settings(),
      (value) => {
        seenSettings.push(value);
      }
    );
    createEffect(
      () => created.current(),
      (value) => {
        seenCurrent.push(value);
      }
    );
    return created;
  });

  flush();
  expect(seenSettings).toEqual([{ mode: 'a', count: 1 }]);
  expect(seenCurrent).toEqual([{ mode: 'a', count: 1 }]);

  // Two updates in one event before flush must compose instead of overwriting each other.
  stored.update({ mode: 'b' });
  stored.update({ count: 99 });

  expect(stored.current()).toEqual({ mode: 'b', count: 10 });
  expect(stored.settings()).toEqual({ mode: 'a', count: 1 });
  expect(JSON.parse(localStorage.getItem(storageName)!)).toEqual({ mode: 'b', count: 10 });

  flush();
  expect(stored.settings()).toEqual({ mode: 'b', count: 10 });
  expect(seenSettings).toEqual([
    { mode: 'a', count: 1 },
    { mode: 'b', count: 10 }
  ]);
  expect(seenCurrent).toEqual([
    { mode: 'a', count: 1 },
    { mode: 'b', count: 10 }
  ]);
});

it('keeps updated values in memory when storage writes fail', () => {
  const stored = createRoot((dispose) => {
    disposers.push(dispose);
    return createStoredSettings(entry);
  });

  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Quota', 'QuotaExceededError');
  });

  stored.update({ mode: 'b' });
  stored.update({ count: 4 });
  expect(stored.current()).toEqual({ mode: 'b', count: 4 });

  flush();
  expect(stored.settings()).toEqual({ mode: 'b', count: 4 });
});

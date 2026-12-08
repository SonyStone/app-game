import type { Accessor } from 'solid-js';
import { createImmediateSignal } from '../../shared/createImmediateSignal';
import { parseHex } from './hsv';
import { jsonSetting, settingsKeys, settingsStore } from '../../shared/settings/settingsStore';

/**
 * Most recently applied colors, newest first, remembered on this device so they survive closing the panel and
 * reloading. Storage failures (private mode, quota) leave the list working for its owning session.
 */
export function createRecentColors(): {
  /** Up to twelve distinct lowercase hex colors, newest first. */
  colors: Accessor<readonly string[]>;
  /** Moves a color to the front and persists the list when storage allows. */
  remember: (hex: string) => void;
} {
  // `remember` builds on the list it last wrote, so repeated calls in one event keep every color.
  const [colors, setColors, latestColors] = createImmediateSignal<readonly string[]>(settingsStore.read(entry));

  return {
    /** Up to {@link LIMIT} distinct lowercase `#rrggbb` colors. */
    colors,
    /** Moves `hex` to the front, dropping a duplicate and the oldest entry beyond the limit. */
    remember(hex: string) {
      const next = [hex, ...latestColors().filter((color) => color !== hex)].slice(0, LIMIT);
      setColors(next);
      settingsStore.write(entry, next);
    }
  };
}

function read(stored: unknown): string[] {
  if (!Array.isArray(stored)) {
    return [];
  }

  // Normalizing can turn distinct stored spellings (`#FFF`, `#ffffff`) into the same color.
  const colors = stored.flatMap((value) => (typeof value === 'string' ? (parseHex(value) ?? []) : []));
  return [...new Set(colors)].slice(0, LIMIT);
}

const LIMIT = 12;

const entry = jsonSetting(settingsKeys.prefs.recentColors, [], read);

import { createStoredSettings } from '../../shared/createStoredSettings';
import { jsonSetting, settingsKeys } from '../../shared/settings/settingsStore';

/**
 * Palm rejection settings, remembered on this device; see `createPalmRejection`. Stored values that are missing or
 * invalid take their defaults, and storage failures keep the choices for this session. Device state outside the
 * operator and intent system: its controls write it directly, never into undo history, an intent tape or a replay.
 */
export function createPalmRejectionSettings() {
  const { current: settings, update } = createStoredSettings(entry);
  return { settings, update };
}

/** How touches beside the pen are told from the free hand's. */
export type PalmRejectionSettings = {
  enabled: boolean;
  /** The hand that holds the pen; its side of the pen is guarded. */
  hand: 'left' | 'right';
  /**
   * CSS pixels from the pen's x to the guarded side's edge: positive values reach past the pen toward the free hand,
   * negative ones stop short of it.
   */
  tolerance: number;
  /** Milliseconds after the pen's last event (or none once it leaves) during which its hand's side is guarded. */
  linger: number;
  /**
   * Whether to guard as for a pen without hover: `auto` while the browser is found not to report the pen hovering
   * (see `createPenHover`), `on` always, `off` never. The guard then lasts `liftLinger` after each lift instead of
   * `linger`, and the pen touching down takes back the touches on its hand's side that landed up to `before`
   * milliseconds earlier.
   */
  hoverless: 'auto' | 'on' | 'off';
  liftLinger: number;
  before: number;
};

/** The settings before the user changes them, as tuned in the tile cluster mockup. */
export const defaultPalmRejection: PalmRejectionSettings = {
  enabled: true,
  hand: 'left',
  tolerance: -100,
  linger: 200,
  hoverless: 'auto',
  // Strokes on the MovinkPad were 300–1000 ms apart.
  liftLinger: 700,
  before: 500
};

function read(parsed: unknown): PalmRejectionSettings {
  const stored = parsed as Partial<Record<keyof PalmRejectionSettings, unknown>>;
  return {
    enabled: typeof stored.enabled === 'boolean' ? stored.enabled : defaultPalmRejection.enabled,
    hand: stored.hand === 'left' || stored.hand === 'right' ? stored.hand : defaultPalmRejection.hand,
    tolerance: finite(stored.tolerance) ?? defaultPalmRejection.tolerance,
    linger: finite(stored.linger) ?? defaultPalmRejection.linger,
    hoverless: readHoverless(stored.hoverless),
    liftLinger: finite(stored.liftLinger) ?? defaultPalmRejection.liftLinger,
    before: finite(stored.before) ?? defaultPalmRejection.before
  };
}

function readHoverless(value: unknown): PalmRejectionSettings['hoverless'] {
  // A checkbox stored a boolean before automatic detection; only a checked one was a choice.
  if (value === true || value === 'on') {
    return 'on';
  }

  return value === 'off' ? 'off' : defaultPalmRejection.hoverless;
}

function finite(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

const entry = jsonSetting(settingsKeys.prefs.palmRejection, defaultPalmRejection, read);

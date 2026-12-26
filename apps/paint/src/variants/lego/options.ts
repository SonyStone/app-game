import { createSignal } from 'solid-js';
import { decodeSetting, jsonSetting, settingsKeys, settingsStore } from '../../shared/settings/settingsStore';
import { defaultCell } from './grid';

/** Accent choices offered in Options → Interface. */
export type LegoAccent = 'neutral' | 'blue' | 'teal' | 'orange' | 'violet';

/** Corner geometry choices offered in Options → Interface. */
export type LegoCorners = 'squircle' | 'round';

/**
 * LEGO's options on this device, as the Options sheet sets them: grid cell edge in CSS pixels, continuous UI
 * brightness (`0..92`, true OLED `#000000` at `0`), accent color, corner style, and the size the brush panel was drawn to. Each field stays absent until the
 * user chooses one. Remembered separately from the board on this device.
 */
export type LegoOptions = {
  cell?: number;
  luminance?: number;
  accent?: LegoAccent;
  corners?: LegoCorners;
  brushPanel?: { width: number; height: number };
};

/** The settings key for LEGO's options. */
export const optionsKey = settingsKeys.workspace.options;

/**
 * The cell sizes the Options sheet offers, in CSS pixels, found on the default board (2026-11-19). Below 24 a one-cell
 * button's 20 px icon touches its edges and named buttons lose their names; above 52 a one-cell value turns from a
 * knob into a slider without its number, and from 60 the default board's plates overlap on a landscape tablet. In
 * steps of 2, so the cell and its gaps stay on whole pixels at a device scale of 1.5.
 */
export const cellRange = { min: 24, max: 52, step: 2 } as const;

/** Continuous UI brightness range (`0` = true OLED black, `92` = quiet daylight). */
export const luminanceRange = { min: 0, max: 92, step: 1 } as const;

/** Default UI brightness when none is stored: quiet dark graphite. */
export const defaultLuminance = 15;

/** Simple brand-free UI brightness presets offered in Options → Interface. */
export const luminancePresets = [
  { id: 'black', label: 'Black', value: 0 },
  { id: 'dark', label: 'Dark', value: defaultLuminance },
  { id: 'gray', label: 'Gray', value: 38 },
  { id: 'light', label: 'Light', value: 88 }
] as const;

/** Accent choices offered in Options → Interface. */
export const accentOptions = [
  { id: 'neutral', label: 'Neutral', swatch: '#8b8e96' },
  { id: 'blue', label: 'Blue', swatch: '#2f6ee8' },
  { id: 'teal', label: 'Teal', swatch: '#0d8275' },
  { id: 'orange', label: 'Orange', swatch: '#bf530c' },
  { id: 'violet', label: 'Violet', swatch: '#714ef0' }
] as const satisfies readonly { id: LegoAccent; label: string; swatch: string }[];

/** Default UI accent when none is stored. */
export const defaultAccent: LegoAccent = 'blue';

/** Corner geometry options offered in Options → Interface. */
export const cornerOptions = [
  { id: 'squircle', label: 'Squircle' },
  { id: 'round', label: 'Round' }
] as const satisfies readonly { id: LegoCorners; label: string }[];

/** The brush panel's size in CSS pixels until the user changes it: two columns of brushes, and the settings' rows. */
export const defaultBrushPanel = { width: 380, height: 540 } as const;

/** The least size of the brush panel that still holds its header, its footer and a brush or a setting between them. */
export const leastBrushPanel = { width: 248, height: 280 } as const;

/** Default corner style when none is stored. */
export const defaultCorners: LegoCorners = 'squircle';

/** The starting cell on every device when neither a stored choice nor a host size is available. */
export function deviceCell() {
  return defaultCell;
}

/**
 * The options on this device, read once, before the first layout, and written back on every change. A missing,
 * corrupt or unreadable entry gives no choice; a refused write keeps the choice until the page closes.
 */
export function createLegoOptions() {
  const [current, setOptions] = createSignal<LegoOptions>(readOptions());

  const update = (patch: Partial<LegoOptions>) => {
    const next = normalOptions({ ...current(), ...patch });
    setOptions(next);
    settingsStore.write(options, next);
  };

  return {
    /** The cell the user chose, a whole step within `cellRange`, or `undefined` while they have not. */
    cell: () => current().cell,
    /** Chooses the cell, settled to the nearest step within `cellRange`, and keeps it. */
    setCell: (cell: number) => update({ cell }),
    /** The active UI brightness (`0..92`), defaulting to `defaultLuminance`. */
    luminance: () => current().luminance ?? defaultLuminance,
    /** Chooses the UI brightness, clamped and rounded within `luminanceRange`, and keeps it. */
    setLuminance: (luminance: number) => update({ luminance }),
    /** The active UI accent color, defaulting to `defaultAccent`. */
    accent: () => current().accent ?? defaultAccent,
    /** Chooses the UI accent color and keeps it. */
    setAccent: (accent: LegoAccent) => update({ accent }),
    /** The active corner style, defaulting to `defaultCorners`. */
    corners: () => current().corners ?? defaultCorners,
    /** Chooses the corner style (`squircle` or `round`) and keeps it. */
    setCorners: (corners: LegoCorners) => update({ corners }),
    /** The size of the brush panel, defaulting to `defaultBrushPanel`. */
    brushPanel: () => current().brushPanel ?? defaultBrushPanel,
    /** Gives the brush panel a size, at least `leastBrushPanel`, and keeps it. */
    setBrushPanel: (brushPanel: { width: number; height: number }) => update({ brushPanel })
  };
}

/**
 * The stored options. Without an entry of their own, a cell size kept by the tile look trial, the control LEGO had
 * before this sheet, is carried over once: written under `optionsKey` and the trial's entry removed, so the trial's
 * key is never read again once the options are stored.
 */
export function readOptions(): LegoOptions {
  const raw = settingsStore.readRaw(optionsKey);
  if (raw === null) {
    return carryOverTrial();
  }

  return decodeSetting(options, raw);
}

const options = jsonSetting(optionsKey, {}, (parsed) =>
  normalOptions(parsed && typeof parsed === 'object' ? (parsed as LegoOptions) : {})
);

const trial = jsonSetting(settingsKeys.workspace.tileLookTrial, {}, (parsed) => {
  const value = parsed as { cellSize?: unknown } | null;
  return normalOptions({ cell: typeof value?.cellSize === 'number' ? value.cellSize : undefined });
});

/** The trial's cell size as options, or no choice when the trial stored none. */
function carryOverTrial(): LegoOptions {
  const carried = settingsStore.read(trial);
  if (settingsStore.write(options, carried)) {
    settingsStore.remove(trial.key);
  }

  return carried;
}

const validAccents = new Set<string>(accentOptions.map((option) => option.id));
const validCorners = new Set<string>(cornerOptions.map((option) => option.id));

/** `options` with only their own valid fields; unset or invalid fields are omitted. */
function normalOptions(input: LegoOptions): LegoOptions {
  const normalized: LegoOptions = {};

  if (typeof input.cell === 'number' && Number.isFinite(input.cell)) {
    const stepped = Math.round(input.cell / cellRange.step) * cellRange.step;
    normalized.cell = Math.min(cellRange.max, Math.max(cellRange.min, stepped));
  }

  if (typeof input.luminance === 'number' && Number.isFinite(input.luminance)) {
    const stepped = Math.round(input.luminance / luminanceRange.step) * luminanceRange.step;
    normalized.luminance = Math.min(luminanceRange.max, Math.max(luminanceRange.min, stepped));
  }

  if (typeof input.accent === 'string' && validAccents.has(input.accent)) {
    normalized.accent = input.accent as LegoAccent;
  }

  if (typeof input.corners === 'string' && validCorners.has(input.corners)) {
    normalized.corners = input.corners as LegoCorners;
  }

  // Until 2026-12-26 the field named one of two looks on trial.
  const { width, height }: Partial<NonNullable<LegoOptions['brushPanel']>> =
    (typeof input.brushPanel === 'object' && input.brushPanel) || {};
  if (Number.isFinite(width) && Number.isFinite(height)) {
    normalized.brushPanel = {
      width: Math.max(leastBrushPanel.width, Math.round(width!)),
      height: Math.max(leastBrushPanel.height, Math.round(height!))
    };
  }

  return normalized;
}

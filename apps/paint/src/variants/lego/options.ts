import { createSignal } from 'solid-js';
import { decodeSetting, jsonSetting, settingsKeys, settingsStore } from '../../shared/settings/settingsStore';
import { defaultCell } from './grid';

/**
 * LEGO's options on this device, as the Options sheet sets them: for now the grid's cell edge in CSS pixels, absent
 * while the user has not chosen one. Remembered separately from the board on this device.
 */
export type LegoOptions = { cell?: number };

/** The settings key for LEGO's grid options. */
export const optionsKey = settingsKeys.workspace.options;

/**
 * The cell sizes the Options sheet offers, in CSS pixels, found on the default board (2026-11-19). Below 24 a one-cell
 * button's 20 px icon touches its edges and named buttons lose their names; above 52 a one-cell value turns from a
 * knob into a slider without its number, and from 60 the default board's plates overlap on a landscape tablet. In
 * steps of 2, so the cell and its gaps stay on whole pixels at a device scale of 1.5.
 */
export const cellRange = { min: 24, max: 52, step: 2 } as const;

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

  return {
    /** The cell the user chose, a whole step within `cellRange`, or `undefined` while they have not. */
    cell: () => current().cell,
    /** Chooses the cell, settled to the nearest step within `cellRange`, and keeps it. */
    setCell(cell: number) {
      const next = normalOptions({ ...current(), cell });
      setOptions(next);
      settingsStore.write(options, next);
    }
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

/** `options` with only their own fields, each valid: the cell a whole step within `cellRange`, or none. */
function normalOptions(options: LegoOptions): LegoOptions {
  const cell = options.cell;
  if (typeof cell !== 'number' || !Number.isFinite(cell)) {
    return {};
  }

  const stepped = Math.round(cell / cellRange.step) * cellRange.step;
  return { cell: Math.min(cellRange.max, Math.max(cellRange.min, stepped)) };
}

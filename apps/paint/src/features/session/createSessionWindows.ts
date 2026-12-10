import { getObserver } from 'solid-js';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import { jsonSetting, settingsKeys, settingsStore } from '../../shared/settings/settingsStore';

/**
 * Which of the session's floating windows are open and where, remembered on this device for every variant: a
 * window opened in one variant is open in the next, at the same place. `PaintEditor` shows them over the variant's
 * UI; a variant only opens them, from wherever its menus are. Storage failures keep the windows for this page.
 */
export function createSessionWindows() {
  const store = createTransactionalStore(settingsStore.read(entry));

  return {
    isOpen: (id: SessionWindowId) => (getObserver() ? store.state[id]?.open : store.peek((s) => s[id]?.open)) ?? false,
    /** The window's top-left corner, or its default place until it was moved. */
    position: (id: SessionWindowId) =>
      (getObserver() ? store.state[id]?.position : store.peek((s) => s[id]?.position)) ?? defaultPosition(id),
    open: (id: SessionWindowId) => update(id, { open: true }),
    close: (id: SessionWindowId) => update(id, { open: false }),
    toggle(id: SessionWindowId) {
      store.transact((draft) => {
        const current = draft[id];
        if (current) {
          current.open = !current.open;
        } else {
          draft[id] = { open: true };
        }
      });
      settingsStore.write(entry, store.peek((s) => s));
    },
    /** Moves the window; `done` once a drag ends, which remembers the place. */
    move(id: SessionWindowId, position: { x: number; y: number }, done: boolean) {
      update(id, { position }, done);
    }
  };

  function update(id: SessionWindowId, patch: Partial<WindowState>, save = true) {
    store.transact((draft) => {
      const current = draft[id];
      if (current) {
        Object.assign(current, patch);
      } else {
        draft[id] = { open: false, ...patch };
      }
    });
    if (!save) {
      return;
    }

    settingsStore.write(entry, store.peek((s) => s));
  }
}

/**
 * The session's windows: `palette`, the mixing palette (see `MixingPaletteWindow`); `pen`, palm rejection, what to do
 * when Chrome loses the pen hover and the way to `pressure`, the pen pressure calibration (see
 * `PressureCalibrationWindow`); and `local-undo`, the local undo's settings, shown while that tool is active.
 */
export type SessionWindowId = 'palette' | 'pen' | 'pressure' | 'local-undo';

type WindowState = { open: boolean; position?: { x: number; y: number } };

/**
 * The palette at the top right, below a variant's top bar; the pen settings in the middle; the calibration, a tall
 * window, at the top left, opposite the side panels most variants open on the right; the local undo there too, beside
 * where tools usually are.
 */
function defaultPosition(id: SessionWindowId) {
  switch (id) {
    case 'palette':
      return { x: Math.max(8, innerWidth - 336), y: 72 };
    case 'pen':
      return { x: Math.max(8, innerWidth / 2 - 160), y: Math.max(8, innerHeight / 2 - 220) };
    case 'pressure':
      return { x: 64, y: 56 };
    case 'local-undo':
      return { x: 72, y: 72 };
  }
}

function read(stored: unknown): Partial<Record<SessionWindowId, WindowState>> {
  const windows: Partial<Record<SessionWindowId, WindowState>> = {};
  for (const id of ['palette', 'pen', 'pressure', 'local-undo'] as const) {
    const value = (stored as Record<string, unknown> | null)?.[id] as Partial<WindowState> | undefined;
    if (typeof value?.open !== 'boolean') {
      continue;
    }

    const position = value.position;
    windows[id] =
      typeof position?.x === 'number' &&
      typeof position.y === 'number' &&
      Number.isFinite(position.x) &&
      Number.isFinite(position.y)
        ? { open: value.open, position: { x: position.x, y: position.y } }
        : { open: value.open };
  }

  return windows;
}

const entry = jsonSetting(settingsKeys.prefs.windows, {}, read);

import { createSignal } from 'solid-js';
import { valueAt, type GridPick, type PresetGrid } from './gridGeometry';

/**
 * Headless choosing session. Call from a Solid owner. The caller owns placement, hover delay, event binding and
 * capture; this factory owns preview, commit and cancellation. Commands use plain session state so successive
 * events do not depend on Solid flushing. On disposal stop delivering events; no cleanup writes are needed.
 */
export function createPresetGrid(options: {
  value: () => number;
  onPreview: (value: number) => void;
  onPick: (value: number) => void;
}) {
  const [grid, setGrid] = createSignal<PresetGrid>();
  const [pick, setPick] = createSignal<GridPick>();
  let session:
    | {
        grid: PresetGrid;
        original: number;
        preview: number;
        mode: 'hover' | 'tap' | 'press';
        press?: { id: number; x: number; y: number; from: 'hover' | 'tap'; entered: boolean; tolerance: number };
      }
    | undefined;

  const preview = (value: number) => {
    if (session && value !== session.preview) {
      session.preview = value;
      options.onPreview(value);
    }
  };
  const point = (x: number, y: number) => {
    const hit = session && valueAt(session.grid, x, y);
    if (session?.press && hit) {
      session.press.entered = true;
    }
    setPick(hit);
    if (session) {
      preview(hit?.value ?? session.original);
    }
    return hit;
  };
  const close = (value?: number) => {
    if (!session) {
      return;
    }
    if (value === undefined) {
      preview(session.original);
    }
    session = undefined;
    setGrid(undefined);
    setPick(undefined);
    if (value !== undefined) {
      options.onPick(value);
    }
  };

  return {
    grid,
    pick,
    /** Opens a fresh snapshot; hover and keyboard/tap sessions wait for a press. */
    open(geometry: PresetGrid, mode: 'hover' | 'tap' = 'hover') {
      close();
      const original = options.value();
      session = { grid: geometry, original, preview: original, mode };
      setGrid(geometry);
    },
    /** Begins the owning pointer's press. Additional pointers are ignored. */
    press(x: number, y: number, id: number, kind = 'mouse') {
      if (!session || session.press) {
        return false;
      }
      session.press = {
        id,
        x,
        y,
        from: session.mode === 'tap' ? 'tap' : 'hover',
        entered: false,
        tolerance: kind === 'mouse' ? 3 : 8
      };
      session.mode = 'press';
      point(x, y);
      return true;
    },
    /** Only the owning pointer previews during a press. Hover callers should filter their own pointer id. */
    move(x: number, y: number, id: number) {
      if (session && (!session.press || session.press.id === id)) {
        point(x, y);
      }
    },
    /** Release over a cell commits. An initial unmoved tap stays open; all other empty releases restore. */
    release(x: number, y: number, id: number) {
      const press = session?.press;
      if (!session || !press || press.id !== id) {
        return;
      }
      const hit = point(x, y);
      if (hit) {
        close(hit.value);
      } else if (!press.entered && press.from !== 'tap' && Math.hypot(x - press.x, y - press.y) < press.tolerance) {
        session.mode = 'tap';
        session.press = undefined;
      } else {
        close();
      }
    },
    /** Pointer cancellation is scoped; omit id for Escape, outside dismissal or explicit close. */
    cancel(id?: number) {
      if (id === undefined || session?.press?.id === id) {
        close();
      }
    },
    /** Keyboard selection previews an exact preset; Enter commits the current preview. */
    step(delta: number) {
      if (!session) {
        return;
      }
      const values = session.grid.presets;
      const current = values.reduce(
        (best, value, index) =>
          Math.abs(value - session!.preview) < Math.abs(values[best]! - session!.preview) ? index : best,
        0
      );
      const index = Math.max(0, Math.min(values.length - 1, current + delta));
      const value = values[index];
      if (value !== undefined) {
        preview(value);
        setPick({
          value,
          preset: value,
          index,
          exact: true,
          row: Math.floor(index / 7),
          x: ((index % 7) + 0.5) * session.grid.cellWidth
        });
      }
    },
    commit() {
      if (session) {
        close(session.preview);
      }
    }
  };
}

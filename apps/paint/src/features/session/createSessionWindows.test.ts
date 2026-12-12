// @vitest-environment jsdom
import { createEffect, createRoot, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { settingsKeys, settingsStorageName } from '../../shared/settings/settingsStore';
import { createSessionWindows } from './createSessionWindows';

const storageName = settingsStorageName(settingsKeys.prefs.windows);
const disposers: (() => void)[] = [];

afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  localStorage.clear();
});

it('composes open, move and toggle in one turn before flush and persists when done', () => {
  const windows = createRoot((dispose) => {
    disposers.push(dispose);
    return createSessionWindows();
  });

  windows.open('palette');
  windows.move('palette', { x: 120, y: 240 }, false);
  windows.open('pen');
  windows.toggle('pen');
  windows.toggle('pen');

  // Same-turn reads reflect all staged changes before flush.
  expect(windows.isOpen('palette')).toBe(true);
  expect(windows.position('palette')).toEqual({ x: 120, y: 240 });
  expect(windows.isOpen('pen')).toBe(true);

  // `move(..., false)` left the drag position unpersisted until `done: true` or another persisted write.
  windows.move('palette', { x: 150, y: 260 }, true);
  expect(windows.position('palette')).toEqual({ x: 150, y: 260 });

  const restored = createRoot((dispose) => {
    disposers.push(dispose);
    return createSessionWindows();
  });
  expect(restored.isOpen('palette')).toBe(true);
  expect(restored.position('palette')).toEqual({ x: 150, y: 260 });
  expect(restored.isOpen('pen')).toBe(true);
  expect(JSON.parse(localStorage.getItem(storageName)!)).toMatchObject({
    palette: { open: true, position: { x: 150, y: 260 } },
    pen: { open: true }
  });
});

it('tracks windows fine-grained so toggling one window does not re-run an observer of another', () => {
  const paletteStates: boolean[] = [];
  const windows = createRoot((dispose) => {
    disposers.push(dispose);
    const created = createSessionWindows();
    createEffect(
      () => created.isOpen('palette'),
      (open) => {
        paletteStates.push(open);
      }
    );
    return created;
  });

  flush();
  expect(paletteStates).toEqual([false]);

  windows.open('pen');
  flush();
  expect(paletteStates).toEqual([false]);

  windows.open('palette');
  flush();
  expect(paletteStates).toEqual([false, true]);

  windows.close('palette');
  flush();
  expect(paletteStates).toEqual([false, true, false]);
});

it('moves one axis without invalidating readers of the other and persists the final point', () => {
  const readY = vi.fn();
  const windows = createRoot((dispose) => {
    disposers.push(dispose);
    const created = createSessionWindows();
    createEffect(() => readY(created.position('pen').y), () => {});
    return created;
  });

  windows.move('pen', { x: 40, y: 80 }, false);
  flush();
  expect(readY).toHaveBeenLastCalledWith(80);
  readY.mockClear();
  windows.move('pen', { x: 150, y: 80 }, true);
  flush();

  expect(readY).not.toHaveBeenCalled();
  expect(windows.position('pen')).toEqual({ x: 150, y: 80 });
  expect(JSON.parse(localStorage.getItem(storageName)!)).toMatchObject({ pen: { position: { x: 150, y: 80 } } });
});

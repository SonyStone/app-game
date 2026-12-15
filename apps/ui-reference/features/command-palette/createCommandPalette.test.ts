import { createRoot, createSignal, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { createCommandPalette, type PaletteCommand } from './createCommandPalette';

it('resets selection on search and catalog change, wraps arrows, and runs only an open existing result', () => {
  const action = vi.fn();
  const { palette, setCommands, dispose } = createRoot((dispose) => {
    const [commands, setCommands] = createSignal<PaletteCommand[]>([
      { id: 'new', title: 'New layer', run: action },
      { id: 'hide', title: 'Hide layer', run: action },
      { id: 'zoom', title: 'Zoom to fit', run: action }
    ]);
    return { palette: createCommandPalette({ commands }), setCommands, dispose };
  });
  flush();
  expect(palette.run()).toBe(false);
  palette.open();
  flush();
  palette.move(-1);
  flush();
  expect(palette.activeIndex()).toBe(2);
  palette.move(1);
  flush();
  expect(palette.activeIndex()).toBe(0);
  palette.move(1);
  flush();
  palette.setQuery('nl');
  flush();
  expect(palette.activeIndex()).toBe(0);
  expect(palette.results()[0]?.matches).toEqual([0, 4]);
  palette.setQuery('xyz');
  flush();
  expect(palette.activeIndex()).toBe(-1);
  palette.move(1);
  expect(palette.run()).toBe(false);
  palette.setQuery('layer');
  flush();
  palette.move(1);
  flush();
  setCommands([{ id: 'new', title: 'New layer', run: action }]);
  flush();
  expect(palette.activeIndex()).toBe(0);
  expect(palette.run()).toBe(true);
  flush();
  expect(palette.isOpen()).toBe(false);
  expect(action).toHaveBeenCalledOnce();
  expect(palette.run()).toBe(false);
  palette.open();
  flush();
  expect(palette.query()).toBe('');
  palette.escape();
  flush();
  expect(palette.isOpen()).toBe(false);
  expect(action).toHaveBeenCalledOnce();
  dispose();
});

it('opens an empty catalog without selecting or running a row', () => {
  const { palette, dispose } = createRoot((dispose) => ({
    palette: createCommandPalette({ commands: () => [] }),
    dispose
  }));
  palette.open();
  flush();
  expect(palette.activeIndex()).toBe(-1);
  expect(palette.run()).toBe(false);
  dispose();
});

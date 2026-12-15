import { createRoot, flush } from 'solid-js';
import { expect, it } from 'vitest';
import { createFileSelection } from './createFileSelection';

it('keeps the anchor fixed when a range grows and shrinks, and toggles with explicit Select mode', () => {
  let dispose!: () => void;
  const grid = createRoot((stop) => {
    dispose = stop;
    return createFileSelection({
      items: () => ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'],
      folder: () => undefined,
      onMove: () => {}
    });
  });
  const plain = { ctrlKey: false, metaKey: false, shiftKey: false };
  try {
    grid.select('A', plain);
    flush();
    grid.setMode('range');
    flush();
    grid.select('E', plain);
    flush();
    expect(grid.selection.selected()).toEqual(['A', 'B', 'D', 'E']);
    grid.select('H', plain);
    flush();
    expect(grid.selection.selected()).toEqual(['A', 'B', 'D', 'E', 'G', 'H']);
    grid.select('E', plain);
    flush();
    expect(grid.selection.selected()).toEqual(['A', 'B', 'D', 'E']);
    expect(grid.selection.anchor()).toBe('A');
    grid.setMode('toggle');
    flush();
    grid.select('I', plain);
    flush();
    expect(grid.selection.selected()).toEqual(['A', 'B', 'D', 'E', 'I']);
    expect(grid.selection.anchor()).toBe('I');
  } finally {
    dispose();
  }
});

it('moves the current selection through the non-drag command and clears the anchor', () => {
  let dispose!: () => void;
  const moved: (readonly string[])[] = [];
  const grid = createRoot((stop) => {
    dispose = stop;
    return createFileSelection({
      items: () => ['A', 'B'],
      folder: () => undefined,
      onMove: (keys) => moved.push(keys)
    });
  });
  try {
    grid.selection.select(['A', 'B']);
    flush();
    grid.moveSelected();
    flush();
    expect(moved).toEqual([['A', 'B']]);
    expect(grid.selection.selected()).toEqual([]);
    expect(grid.selection.anchor()).toBeNull();
  } finally {
    dispose();
  }
});

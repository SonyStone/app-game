// @vitest-environment jsdom
import { createRoot, flush } from 'solid-js';
import { afterEach, expect, it } from 'vitest';
import { createCustomToolbar } from './createCustomToolbar';

afterEach(() => localStorage.clear());

it('keeps every dock and undock made in one event and remembers the order', () => {
  const toolbar = createRoot(() => createCustomToolbar());
  flush();

  toolbar.dock('fill', 0);
  toolbar.dock('gradient', 1);
  toolbar.dock('pattern', 0);
  toolbar.undock('fill');
  flush();

  expect(toolbar.ids()).toEqual(['pattern', 'gradient']);
  expect(createRoot(() => createCustomToolbar()).ids()).toEqual(['pattern', 'gradient']);
});

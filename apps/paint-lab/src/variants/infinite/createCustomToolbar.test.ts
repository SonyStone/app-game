// @vitest-environment jsdom
import { flush } from 'solid-js';
import { afterEach, expect, it } from 'vitest';
import { disposeRoots, inRoot, published } from '../../testing/ownedRoots';
import { createCustomToolbar } from './createCustomToolbar';

afterEach(() => {
  disposeRoots();
  localStorage.clear();
});

it('keeps every dock and undock made in one event and remembers the order', () => {
  const toolbar = inRoot(createCustomToolbar);
  const shown = published(() => toolbar.ids());
  flush();

  toolbar.dock('fill', 0);
  toolbar.dock('gradient', 1);
  toolbar.dock('pattern', 0);
  toolbar.undock('fill');
  expect(toolbar.ids()).toEqual(['pattern', 'gradient']);
  expect(shown()).toEqual([]);
  flush();

  expect(shown()).toEqual(['pattern', 'gradient']);
  expect(inRoot(createCustomToolbar).ids()).toEqual(['pattern', 'gradient']);
});

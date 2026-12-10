// @vitest-environment jsdom
import { flush } from 'solid-js';
import { afterEach, expect, it } from 'vitest';
import { disposeRoots, inRoot, published } from '../../testing/ownedRoots';
import { createBrushFavorites } from './createBrushFavorites';

afterEach(() => {
  disposeRoots();
  localStorage.clear();
});

it('keeps every heart toggled in one event, newest first, and remembers them', () => {
  const hearts = inRoot(createBrushFavorites);
  const shown = published(() => hearts.favorites());
  flush();

  hearts.toggle('ink');
  hearts.toggle('pencil');
  hearts.toggle('marker');
  hearts.toggle('ink');
  expect(hearts.favorites()).toEqual(['marker', 'pencil']);
  expect(shown()).toEqual([]);
  flush();

  expect(shown()).toEqual(['marker', 'pencil']);
  expect(inRoot(createBrushFavorites).favorites()).toEqual(['marker', 'pencil']);
});

// @vitest-environment jsdom
import { createRoot, flush } from 'solid-js';
import { afterEach, expect, it } from 'vitest';
import { createBrushFavorites } from './createBrushFavorites';

afterEach(() => localStorage.clear());

it('keeps every heart toggled in one event, newest first, and remembers them', () => {
  const hearts = createRoot(() => createBrushFavorites());
  flush();

  hearts.toggle('ink');
  hearts.toggle('pencil');
  hearts.toggle('marker');
  hearts.toggle('ink');
  flush();

  expect(hearts.favorites()).toEqual(['marker', 'pencil']);
  expect(createRoot(() => createBrushFavorites()).favorites()).toEqual(['marker', 'pencil']);
});

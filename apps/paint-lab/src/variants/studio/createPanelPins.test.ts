// @vitest-environment jsdom
import { flush } from 'solid-js';
import { afterEach, expect, it } from 'vitest';
import { disposeRoots, inRoot, published } from '../../testing/ownedRoots';
import { createPanelPins } from './createPanelPins';

afterEach(() => {
  disposeRoots();
  localStorage.clear();
});

it('keeps every pin set in one event and remembers them', () => {
  const pins = inRoot(createPanelPins);
  const brush = published(() => pins.pinned('brush'));
  const fill = published(() => pins.pinned('fill'));
  flush();

  pins.setPinned('brush', true);
  pins.setPinned('fill', true);
  pins.setPinned('fill', false);
  pins.setPinned('fill', true);
  expect(pins.pinned('brush')).toBe(true);
  expect(brush()).toBe(false);
  flush();

  expect([brush(), fill()]).toEqual([true, true]);
  expect(inRoot(createPanelPins).pinned('brush')).toBe(true);
});

// @vitest-environment jsdom
import { flush } from 'solid-js';
import { afterEach, expect, it } from 'vitest';
import { disposeRoots, inRoot, published } from '../../testing/ownedRoots';
import { createZenSettings } from './createZenSettings';

afterEach(() => {
  disposeRoots();
  localStorage.clear();
});

it('composes choices made in one event and remembers them', () => {
  const zen = inRoot(createZenSettings);
  const shown = published(() => ({
    active: zen.active(),
    size: zen.slots()[2]?.settings.size,
    hand: zen.hand(),
    placement: zen.placement()
  }));
  flush();
  const before = shown();

  zen.setActive(2);
  zen.updateSlot(2, { settings: { size: 30 } });
  zen.setHand('right');
  expect([zen.active(), zen.slots()[2]?.settings.size, zen.hand()]).toEqual([2, 30, 'right']);
  expect(shown()).toEqual(before);
  flush();

  expect(shown()).toMatchObject({ active: 2, size: 30, hand: 'right' });
  expect(shown().placement).not.toEqual(before.placement);
  const reloaded = inRoot(createZenSettings);
  expect([reloaded.active(), reloaded.slots()[2]?.settings.size, reloaded.hand()]).toEqual([2, 30, 'right']);
});

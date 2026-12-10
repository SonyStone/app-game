// @vitest-environment jsdom
import { createRoot, flush } from 'solid-js';
import { afterEach, expect, it } from 'vitest';
import { createZenSettings } from './createZenSettings';

afterEach(() => localStorage.clear());

it('composes choices made in one event and remembers them', () => {
  const zen = createRoot(() => createZenSettings());
  flush();
  const placement = zen.placement();

  zen.setActive(2);
  zen.updateSlot(2, { settings: { size: 30 } });
  zen.setHand('right');
  flush();

  expect(zen.active()).toBe(2);
  expect(zen.slots()[2]?.settings.size).toBe(30);
  expect(zen.hand()).toBe('right');
  expect(zen.placement()).not.toEqual(placement);
  const reloaded = createRoot(() => createZenSettings());
  expect([reloaded.active(), reloaded.slots()[2]?.settings.size, reloaded.hand()]).toEqual([2, 30, 'right']);
});

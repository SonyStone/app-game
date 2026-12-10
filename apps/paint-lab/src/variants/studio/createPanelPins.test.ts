// @vitest-environment jsdom
import { createRoot, flush } from 'solid-js';
import { afterEach, expect, it } from 'vitest';
import { createPanelPins } from './createPanelPins';

afterEach(() => localStorage.clear());

it('keeps every pin set in one event and remembers them', () => {
  const pins = createRoot(() => createPanelPins());
  flush();

  pins.setPinned('brush', true);
  pins.setPinned('fill', true);
  expect(pins.pinned('brush')).toBe(true);
  flush();

  expect(pins.pinned('fill')).toBe(true);
  expect(createRoot(() => createPanelPins()).pinned('brush')).toBe(true);
});

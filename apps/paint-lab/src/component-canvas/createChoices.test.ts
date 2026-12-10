// @vitest-environment jsdom
import { createRoot, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createChoices } from './createChoices';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('keeps every star and comment changed in one event', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('<!doctype html>', { status: 404 }))
  );
  const { choices, dispose } = createRoot((dispose) => ({ choices: createChoices(), dispose }));
  await vi.waitFor(() => expect(choices.status()).toBe('offline'));

  choices.toggleStar('a', 'A');
  choices.setComment('a', 'A', 'keep');
  choices.toggleStar('b', 'B');
  choices.toggleStar('b', 'B');
  flush();

  expect(choices.choice('a')).toMatchObject({ label: 'A', star: true, comment: 'keep' });
  expect(choices.choice('b')).toBeUndefined();
  dispose();
});

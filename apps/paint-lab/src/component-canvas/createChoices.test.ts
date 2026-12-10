// @vitest-environment jsdom
import { flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { disposeRoots, inRoot, published } from '../testing/ownedRoots';
import { createChoices } from './createChoices';

afterEach(() => {
  disposeRoots();
  vi.unstubAllGlobals();
});

it('keeps every star and comment changed in one event', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('<!doctype html>', { status: 404 }))
  );
  const choices = inRoot(createChoices);
  const shownA = published(() => choices.choice('a'));
  await vi.waitFor(() => expect(choices.status()).toBe('offline'));

  choices.toggleStar('a', 'A');
  choices.setComment('a', 'A', 'keep');
  choices.toggleStar('b', 'B');
  choices.toggleStar('b', 'B');
  expect(choices.choice('a')).toMatchObject({ label: 'A', star: true, comment: 'keep' });
  expect(shownA()).toBeUndefined();
  flush();

  expect(shownA()).toMatchObject({ label: 'A', star: true, comment: 'keep' });
  expect(choices.choice('b')).toBeUndefined();
});

// @vitest-environment jsdom
import { gpuError } from '@app-game/solid-gpu/errors';
import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { engineError } from '../../shared/errors';
import { createAutoRestore } from './createAutoRestore';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('restores after a device loss, waiting until the page is visible', async () => {
  let visibility: DocumentVisibilityState = 'hidden';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  const { setError, restore } = mount();

  setError(gpuError('lost', 'The graphics device was disconnected.'));
  await Promise.resolve();
  flush();
  expect(restore).not.toHaveBeenCalled();

  visibility = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  await Promise.resolve();
  flush();
  expect(restore).toHaveBeenCalledOnce();
});

it('leaves other failures and a quick repeated loss to the error notice', async () => {
  vi.useFakeTimers();
  const { setError, restore } = mount();

  setError(engineError('stopped', 'The drawing engine stopped.'));
  flush();
  setError(gpuError('validation', 'Invalid pipeline.'));
  await Promise.resolve();
  flush();
  expect(restore).not.toHaveBeenCalled();

  setError(gpuError('lost', 'Lost.'));
  await Promise.resolve();
  flush();
  setError(undefined);
  flush();
  vi.advanceTimersByTime(5_000);
  setError(gpuError('lost', 'Lost again.'));
  await Promise.resolve();
  flush();
  expect(restore).toHaveBeenCalledOnce();

  setError(undefined);
  flush();
  vi.advanceTimersByTime(30_000);
  setError(gpuError('lost', 'Lost later.'));
  await Promise.resolve();
  flush();
  expect(restore).toHaveBeenCalledTimes(2);
});

it('lets manual recovery or dismissal win before an automatic retry runs', async () => {
  const { error, setError, restore, restoreRenderer } = mount();
  setError(gpuError('lost', 'Lost'));
  setError(undefined);
  await Promise.resolve();
  flush();
  expect(restore).not.toHaveBeenCalled();

  setError(gpuError('lost', 'Lost again'));
  restoreRenderer();
  await Promise.resolve();
  flush();
  expect(restore).toHaveBeenCalledOnce();
  expect(error()).toBeUndefined();
});

it('cancels a pending retry if a newer error arrives or the session closes', async () => {
  const { error, setError, restore } = mount();
  const newer = engineError('stopped', 'Stopped');
  setError(gpuError('lost', 'Lost'));
  setError(newer);
  await Promise.resolve();
  flush();
  expect(error()).toBe(newer);
  expect(restore).not.toHaveBeenCalled();

  setError(gpuError('lost', 'Lost'));
  dispose?.();
  dispose = undefined;
  await Promise.resolve();
  expect(restore).not.toHaveBeenCalled();
});

function mount() {
  let notices!: ReturnType<typeof createAutoRestore>;
  const restore = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => {
    notices = createAutoRestore(restore);
    return <div />;
  }, host);
  flush();
  return { ...notices, restore };
}

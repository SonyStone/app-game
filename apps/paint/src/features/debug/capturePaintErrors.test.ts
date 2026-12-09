// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { capturePaintErrors } from './capturePaintErrors';

it('wraps once for overlapping owners and restores the original console methods', () => {
  const original = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const first = vi.fn();
  const second = vi.fn();
  const stopFirst = capturePaintErrors(window, first);
  const wrapper = console.warn;
  const stopSecond = capturePaintErrors(window, second);
  try {
    expect(console.warn).toBe(wrapper);
    console.warn('STRICT_READ_UNTRACKED', new Error('outside tracking'));
    expect(original).toHaveBeenCalledExactlyOnceWith('STRICT_READ_UNTRACKED', expect.any(Error));
    expect(first).toHaveBeenCalledExactlyOnceWith({
      source: 'solid-strict-read', message: 'STRICT_READ_UNTRACKED outside tracking', stack: expect.stringContaining('outside tracking')
    });
    expect(second).toHaveBeenCalledTimes(1);
    stopFirst();
    window.dispatchEvent(new ErrorEvent('error', { message: 'uncaught', error: new Error('uncaught') }));
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenLastCalledWith({ source: 'window.error', message: 'uncaught', stack: expect.stringContaining('uncaught') });
    stopSecond();
    expect(console.warn).toBe(original);
  } finally {
    stopFirst();
    stopSecond();
    original.mockRestore();
  }
});

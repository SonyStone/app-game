// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { capturePaintErrors } from './capturePaintErrors';
import { createPaintTrace } from './paintTrace';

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
      source: 'solid-strict-read', warning: true, message: 'STRICT_READ_UNTRACKED outside tracking',
      stack: expect.stringContaining('outside tracking')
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

it('keeps repeated native worker crash events with their reporting location', () => {
  const trace = createPaintTrace();
  const cause = { kind: 'error', cause: new ErrorEvent('error', { message: 'Worker crashed', filename: 'worker.js', lineno: 3, colno: 7 }) };
  const failure = { kind: 'engine', code: 'stopped', message: 'Worker crashed', cause } as const;
  trace.observer.error(failure);
  trace.observer.error(failure);
  const errors = trace.recentErrors();
  expect(errors).toMatchObject([
    { source: 'worker', code: 'stopped', stack: 'worker.js:3:7', count: 1 },
    { source: 'worker', code: 'stopped', stack: 'worker.js:3:7', count: 1 }
  ]);
  expect(errors[1]!.sequence).toBeGreaterThan(errors[0]!.sequence);
});

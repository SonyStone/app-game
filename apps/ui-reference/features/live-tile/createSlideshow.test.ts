import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createSlideshow } from './createSlideshow';

afterEach(() => vi.useRealTimers());

it('samples independent periods once, wraps and cancels on disposal', () => {
  vi.useFakeTimers();
  const random = vi.fn().mockReturnValueOnce(0).mockReturnValueOnce(1);
  const { first, second, dispose } = createRoot((dispose) => ({
    first: createSlideshow(
      () => 2,
      () => false,
      random
    ),
    second: createSlideshow(
      () => 3,
      () => false,
      random
    ),
    dispose
  }));
  flush();
  expect([first.periodMs, second.periodMs]).toEqual([5000, 9000]);
  vi.advanceTimersByTime(5000);
  flush();
  expect(first.slides()).toEqual({ current: 1, previous: 0 });
  expect(second.slides()).toEqual({ current: 0 });
  vi.advanceTimersByTime(5000);
  flush();
  expect(first.slides()).toEqual({ current: 0, previous: 1 });
  expect(second.slides()).toEqual({ current: 1, previous: 0 });
  expect(random).toHaveBeenCalledTimes(2);
  dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it('stops for zero/one slide and reactive reduced motion, resets on count changes', () => {
  vi.useFakeTimers();
  const [count, setCount] = createSignal(0);
  const [reduced, setReduced] = createSignal(false);
  const { slides, dispose } = createRoot((dispose) => ({ ...createSlideshow(count, reduced, () => 0), dispose }));
  flush();
  expect(vi.getTimerCount()).toBe(0);
  setCount(1);
  flush();
  expect(vi.getTimerCount()).toBe(0);
  setCount(3);
  flush();
  vi.advanceTimersByTime(5000);
  flush();
  expect(slides().current).toBe(1);
  setReduced(true);
  flush();
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(20000);
  expect(slides().current).toBe(1);
  setReduced(false);
  flush();
  expect(vi.getTimerCount()).toBe(1);
  setCount(1);
  flush();
  expect(slides()).toEqual({ current: 0 });
  expect(vi.getTimerCount()).toBe(0);
  dispose();
});

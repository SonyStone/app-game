import { createRoot, createSignal, flush } from 'solid-js';
import { describe, expect, it } from 'vitest';
import { createNotchedScrub } from './createNotchedScrub';

describe('createNotchedScrub', () => {
  it('sends relative steps, suppresses repeats and reverses direction', () => {
    const { scrub, steps, dispose } = createRoot((dispose) => {
      const steps: number[] = [];
      const scrub = createNotchedScrub({ count: () => 7, current: () => 6, onStep: (step) => steps.push(step) });
      return { scrub, steps, dispose };
    });
    scrub.begin();
    [5, 4, 4, 1, 3, 99, -10].forEach(scrub.goTo);
    expect(steps).toEqual([-1, -1, -3, 2, 3, -6]);
    flush();
    expect(scrub.position()).toBe(0);
    scrub.end();
    flush();
    expect(scrub.position()).toBe(6);
    dispose();
  });

  it('does not double steps when asynchronous engine replies arrive mid-drag', async () => {
    const { scrub, replies, steps, dispose } = createRoot((dispose) => {
      const [current, setCurrent] = createSignal(6);
      const steps: number[] = [];
      const replies: (() => void)[] = [];
      const scrub = createNotchedScrub({
        count: () => 7,
        current,
        onStep(delta) {
          steps.push(delta);
          replies.push(() => setCurrent((value) => value + delta));
        }
      });
      return { scrub, replies, steps, dispose };
    });
    scrub.begin();
    scrub.goTo(5);
    scrub.goTo(4);
    await Promise.resolve();
    replies.shift()!();
    flush();
    expect(scrub.position()).toBe(4);
    scrub.goTo(4);
    scrub.goTo(3);
    expect(steps).toEqual([-1, -1, -1]);
    replies.forEach((reply) => reply());
    flush();
    scrub.end();
    flush();
    expect(scrub.position()).toBe(3);
    dispose();
  });

  it('maps endpoints and half-notches, including empty and narrow tracks', () => {
    const { scrub, setCount, dispose } = createRoot((dispose) => {
      const [count, setCount] = createSignal(5);
      const scrub = createNotchedScrub({ count, current: () => 0, onStep: () => {} });
      return { scrub, setCount, dispose };
    });
    expect([-100, 28, 48, 68, 188, 999].map((x) => scrub.notchAt(x, 10, 196))).toEqual([0, 0, 1, 1, 4, 4]);
    expect(scrub.notchAt(100, 0, 30)).toBe(0);
    setCount(1);
    flush();
    expect(scrub.fraction()).toBe(0);
    expect(scrub.notchAt(100, 0, 200)).toBe(0);
    setCount(0);
    scrub.goTo(4);
    expect(scrub.position()).toBe(0);
    dispose();
  });
});

import { createEffect, createSignal } from 'solid-js';

/**
 * Cycles slide indices under the caller's owner. Count changes reset to zero; zero/one slide and reduced
 * motion stop the timer. Each instance samples one 5–9 s period. Supply random for reproducible tests.
 * The caller supplies a reactive reduced-motion preference; this helper has no DOM dependency.
 */
export function createSlideshow(count: () => number, reducedMotion: () => boolean, random = Math.random) {
  const periodMs = 5000 + Math.max(0, Math.min(1, random())) * 4000;
  const [slides, setSlides] = createSignal<{ current: number; previous?: number }>(() => {
    count();
    return { current: 0 };
  });

  createEffect(
    () => ({ count: count(), reduced: reducedMotion() }),
    ({ count, reduced }) => {
      if (count <= 1 || reduced) {
        return;
      }

      const timer = setInterval(() => {
        setSlides((previous) => ({ current: (previous.current + 1) % count, previous: previous.current }));
      }, periodMs);
      return () => clearInterval(timer);
    }
  );

  return { slides, periodMs };
}

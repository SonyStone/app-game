import type { RuntimeClock } from '../runtime/context';

type Timer = { dueUs: number; run: () => void };

/** A monotonic microsecond clock with FIFO ordering for timers with the same deadline. */
export function createIntentClock() {
  let nowUs = 0;
  let nextId = 0;
  const timers = new Map<number, Timer>();
  const clock: RuntimeClock = {
    now: () => nowUs / 1000,
    setTimeout(run, delayMs) {
      const id = ++nextId;
      timers.set(id, { dueUs: nowUs + Math.max(0, Math.round(delayMs * 1000)), run });
      return id;
    },
    clearTimeout(handle) {
      if (typeof handle === 'number') {
        timers.delete(handle);
      }
    }
  };

  return { clock, advanceTo, get atUs() { return nowUs; } };

  /** Runs due callbacks one at a time and lets their queued work start before advancing again. */
  async function advanceTo(atUs: number) {
    if (!Number.isSafeInteger(atUs) || atUs < nowUs) {
      throw new Error('The Paint intent clock cannot run backwards.');
    }

    for (let turns = 0; turns < 100_000; turns++) {
      let next: [number, Timer] | undefined;
      for (const timer of timers) {
        if (timer[1].dueUs <= atUs && (!next || timer[1].dueUs < next[1].dueUs)) {
          next = timer;
        }
      }

      if (!next) {
        nowUs = atUs;
        return;
      }

      timers.delete(next[0]);
      nowUs = next[1].dueUs;
      next[1].run();
      await Promise.resolve();
    }

    throw new Error('The Paint intent clock exceeded its due-timer limit.');
  }
}

import type { RuntimeContext } from './context';

/** Keeps the GPU warm briefly after pen hover, using the viewport's ordered idle frame. */
export function createViewportWarmup(
  { lifetime, enqueue, onCleanup, clock }: Pick<RuntimeContext, 'lifetime' | 'enqueue' | 'onCleanup' | 'clock'>,
  drawIdleFrame: () => Promise<void> | undefined
) {
  let warmUntil = 0;
  let warmTimer: ReturnType<typeof clock.setTimeout> | undefined;
  let warming = false;

  onCleanup(() => clock.clearTimeout(warmTimer));

  return {
    /** Whether hover is still within the warm window, even if a stroke is drawing its own frames. */
    get warming() { return clock.now() < warmUntil; },
    warmGpu
  };

  /**
   * Redraws the whole view about once a display frame until `warmWindowMs` after the latest call, while no stroke
   * draws frames itself. Mobile GPUs such as the MovinkPad's Adreno lower their clock after about 200 ms idle and
   * need several loaded frames to raise it, which made the first frames of a stroke two to three times slower.
   */
  function warmGpu() {
    warmUntil = clock.now() + warmWindowMs;
    if (warming) {
      return;
    }
    warming = true;
    const tick = () => {
      warmTimer = undefined;
      if (!lifetime.active || clock.now() >= warmUntil) {
        warming = false;
        return;
      }

      enqueue(async () => {
        try {
          const drawing = drawIdleFrame();
          if (drawing) {
            await drawing;
          }
        } finally {
          warmTimer = clock.setTimeout(tick, warmIntervalMs);
        }
      });
    };
    tick();
  }
}

/** How long one pen hover report keeps the GPU warm, in milliseconds; see `warmGpu`. */
const warmWindowMs = 400;

/** Pause between warming frames, in milliseconds: about one 60 Hz display frame. */
const warmIntervalMs = 16;

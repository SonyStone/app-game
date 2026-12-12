/**
 * Bound queued brush work even when the CPU can submit much faster than the GPU paints.
 * Each checkpoint follows a complete solver batch or input chunk. A stalled preceding
 * fence reduces the next allowance, while spare capacity restores it gradually.
 */
export function createStrokeFrameBudget() {
  let queued = 0;
  let limit = 56;
  let first = true;
  return {
    /** Called once per safe presentation opportunity. The time limit also covers slow CPU batches. */
    due(elapsedMs: number, work = 1) {
      queued += work;
      return queued >= limit || elapsedMs >= (first ? 1 : 16);
    },
    /** Excludes CPU render time. A final drain must not tune the next stroke. */
    presented(waitMs: number) {
      first = false;
      queued = 0;
      if (waitMs >= 8) {
        limit = Math.max(48, limit - 8);
      } else if (waitMs < 2) {
        limit = Math.min(64, limit + 2);
      }
    }
  };
}

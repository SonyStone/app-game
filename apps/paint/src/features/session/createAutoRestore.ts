import { createEventListener } from '@solid-primitives/event-listener';
import { createSignal, latest, onCleanup } from 'solid-js';
import type { PaintError } from '../../shared/errors';

/**
 * Owns the session notice. A visible GPU loss restarts the renderer after the engine has finished
 * pausing. A hidden page waits for visibility. Dismissal, replacement and disposal cancel the retry.
 * Repeated losses within 30 seconds stay available for manual recovery.
 */
export function createAutoRestore(recover: () => void) {
  const [error, publish] = createSignal<PaintError>();
  let restoredAt = -Infinity;
  let disposed = false;

  createEventListener(document, 'visibilitychange', retry);
  onCleanup(() => {
    disposed = true;
  });

  return { error, setError, restoreRenderer };

  /** Functional updates see earlier notices from this turn, including a dismissal. */
  function setError(next: PaintError | undefined | ((current: PaintError | undefined) => PaintError | undefined)) {
    const notice = publish(next);
    if (notice?.kind === 'gpu' && notice.code === 'lost') {
      // The transport reports the error before it pauses the session. Recheck the latest notice afterwards.
      queueMicrotask(retry);
    }
    return notice;
  }

  function retry() {
    if (disposed || document.visibilityState !== 'visible') {
      return;
    }

    const notice = latest(error);
    if (notice?.kind !== 'gpu' || notice.code !== 'lost' || performance.now() - restoredAt < retryWindowMs) {
      return;
    }

    restoredAt = performance.now();
    restoreRenderer();
  }

  /** Manual recovery bypasses the automatic retry window. */
  function restoreRenderer() {
    publish(undefined);
    recover();
  }
}

const retryWindowMs = 30_000;

import type { JSX } from '@solidjs/web';
import { Errored, Show } from 'solid-js';
import styles from './LegoStudio.module.css';

/**
 * Keeps a failure inside one region of the editor (the board, a dialog, a menu, a popup), so the drawing and every
 * other region keep working. While `children` throw, a card names the region and offers Retry, which mounts them
 * again, and the region's own ways out: Close (`onClose`, then a retry, so the region opens afresh next time) and
 * any `actions`. `shown` hides the card while the region
 * would not be visible anyway, such as a closed dialog; the failure stays until Retry or until the boundary unmounts.
 */
export function RegionBoundary(props: {
  /** What failed, as the card says it: "The brush studio". */
  name: string;
  /** Whether the card shows; true by default. */
  shown?: boolean;
  /** Puts the region away, as its own Close or Escape would. */
  onClose?: () => void;
  /** More buttons, such as Reset layout; each should call `retry` once it has acted. */
  actions?: (retry: () => void) => JSX.Element;
  children: JSX.Element;
}) {
  return (
    <Errored
      fallback={(_error, retry) => (
        <Show when={props.shown ?? true}>
          <div class={styles.failedRegion} role="group" aria-label={`${props.name} failed`}>
            <p>{props.name} failed.</p>
            <button type="button" class={styles.editButton} onClick={retry}>
              Retry
            </button>
            <Show when={props.onClose}>
              {(close) => (
                <button
                  type="button"
                  class={styles.editButton}
                  onClick={() => {
                    close()();
                    retry();
                  }}
                >
                  Close
                </button>
              )}
            </Show>
            {props.actions?.(retry)}
          </div>
        </Show>
      )}
    >
      {props.children}
    </Errored>
  );
}

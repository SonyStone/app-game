import { createEventListener } from '@solid-primitives/event-listener';
import { createSignal, onCleanup } from 'solid-js';

/**
 * Shared tooltip timing under a Solid owner. Cold hover waits `delay` ms (400); hover within `cooldown` ms (300)
 * of hiding a visible hint waits `skipDelay` ms (0). Leaving before opening never warms the group.
 * `on(id)` binds mouse/hovering-pen and keyboard focus; touch and pressed pointers do not open hints.
 * Any window pointer press cancels pending/visible hints, even if Chrome loses a pen's pointerleave.
 * Keyboard focus opens immediately; Escape dismisses. Return `shown().element` to the caller for placement.
 * Timings are fixed at creation, finite nonnegative milliseconds. Disposal clears timers/listeners without writes.
 */
export function createHintGroup<Id extends string>(
  options: { delay?: number; skipDelay?: number; cooldown?: number } = {}
) {
  const { delay = 400, skipDelay = 0, cooldown = 300 } = options;
  for (const value of [delay, skipDelay, cooldown]) {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError('Hint timings must be finite nonnegative milliseconds.');
    }
  }

  const [shown, setShown] = createSignal<{ id: Id; element: HTMLElement }>();
  const [warm, setWarm] = createSignal(false);
  let opening: ReturnType<typeof setTimeout> | undefined;
  let cooling: ReturnType<typeof setTimeout> | undefined;
  let focused: Id | undefined;
  let disposed = false;

  const hide = () => {
    clearTimeout(opening);
    if (shown()) {
      setShown(undefined);
      clearTimeout(cooling);
      cooling = setTimeout(() => setWarm(false), cooldown);
    }
  };
  const dismiss = () => {
    focused = undefined;
    hide();
  };
  const show = (id: Id, element: HTMLElement) => {
    clearTimeout(opening);
    clearTimeout(cooling);
    setWarm(true);
    setShown({ id, element });
  };

  createEventListener(() => (typeof window === 'undefined' ? undefined : window), 'pointerdown', dismiss, {
    capture: true,
    passive: true
  });
  createEventListener(
    () => (typeof window === 'undefined' ? undefined : window),
    'keydown',
    (event) => {
      if (event.key === 'Escape') {
        dismiss();
      }
    }
  );
  onCleanup(() => {
    disposed = true;
    clearTimeout(opening);
    clearTimeout(cooling);
  });

  return {
    /** Visible hint and its anchor, or undefined. The caller owns markup and positioning. */
    shown,
    /** True while a hint is visible and throughout its cooldown window. */
    warm,
    /** Cancels pending opening and hides the hint. Only a visible hint starts the cooldown. */
    hide: dismiss,
    /** Spread once onto a focusable control. No per-control timers or listeners are allocated. */
    on(id: Id) {
      return {
        onPointerEnter(event: PointerEvent & { currentTarget: HTMLElement }) {
          if (disposed || event.pointerType === 'touch' || event.buttons !== 0) {
            return;
          }

          const element = event.currentTarget;
          clearTimeout(opening);
          opening = setTimeout(() => show(id, element), warm() ? skipDelay : delay);
        },
        onPointerLeave() {
          if (!disposed && focused !== id) {
            hide();
          }
        },
        onFocus(event: FocusEvent & { currentTarget: HTMLElement }) {
          if (!disposed && event.currentTarget.matches(':focus-visible')) {
            focused = id;
            show(id, event.currentTarget);
          }
        },
        onBlur() {
          if (!disposed) {
            focused = undefined;
            hide();
          }
        }
      };
    }
  };
}

import type { ToolLoan } from '../../../features/tool-loan';
import { flush, onCleanup } from 'solid-js';

/**
 * Press handling of the parts that choose a tool, beside their own click: a part held down is pressed at once, without
 * waiting for the lift, so that the other hand can draw with its tool meanwhile; the lift then gives the tool back, as
 * `borrow`'s loan does. A short press is the part's own click, and so is a long one that nothing was drawn under, but
 * for the wait. With `take` a hold does that instead of the part's click, and its tool always goes back. Must be created
 * within a Solid owner.
 */
export function createPartHold(borrow: (drawing?: PointerEvent) => ToolLoan | undefined, take?: () => void) {
  let holding: AbortController | undefined;
  onCleanup(() => holding?.abort());

  return (event: PointerEvent) => {
    const button = event.target instanceof Element ? event.target.closest('button') : null;
    if (holding || event.button !== 0 || !button || button.disabled) {
      return;
    }

    const controller = new AbortController();
    holding = controller;
    const { signal } = controller;
    let loan: ToolLoan | undefined;
    const start = (drawing?: PointerEvent) => {
      if (loan) {
        return;
      }

      loan = borrow(drawing);
      if (loan) {
        clearTimeout(timer);
        if (take) {
          take();
        } else {
          button.click();
        }

        flush();
      }
    };
    const timer = setTimeout(start, holdAfter);
    const end = () => {
      controller.abort();
      holding = undefined;
    };

    signal.addEventListener('abort', () => clearTimeout(timer));
    window.addEventListener(
      'pointerdown',
      // The pen may come down before the press counts as a hold: its stroke is drawn with this tool already.
      start,
      { capture: true, signal }
    );
    window.addEventListener(
      'pointerup',
      (up) => {
        if (up.pointerId === event.pointerId) {
          end();
          if (loan) {
            skipClick(button);
            loan.giveBack(take !== undefined);
          }
        }
      },
      { capture: true, signal }
    );
    window.addEventListener(
      'pointercancel',
      (cancelled) => {
        if (cancelled.pointerId === event.pointerId) {
          end();
          loan?.lose();
        }
      },
      { capture: true, signal }
    );
  };
}

/** Milliseconds after which a press is a hold: longer than a tap, and over before the pen arrives. */
const holdAfter = 180;

/** Stops the click the browser makes of a lift from `button`, which was pressed while it was held. */
function skipClick(button: HTMLButtonElement) {
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const stop = () => {
    clearTimeout(lapse);
    controller.abort();
  };
  const lapse = setTimeout(stop, 300);

  window.addEventListener('pointerdown', stop, options);
  window.addEventListener(
    'click',
    (event) => {
      if (event.target instanceof Node && button.contains(event.target)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        stop();
      }
    },
    options
  );
}

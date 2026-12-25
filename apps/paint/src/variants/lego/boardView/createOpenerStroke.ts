import { flush, onCleanup } from 'solid-js';
import { createMenuStroke } from '../../../shared/ui/createMenuStroke';

/**
 * Press handling of the parts that open a folder or a popup, beside their own click: a press dragged off the button
 * opens at once, and the same stroke chooses in what it opened, as in the menus of a desktop; see `createMenuStroke`.
 * So what lies behind a button of a bare board is one stroke away. A press lifted on the button is its ordinary click,
 * and one that ends beside everything leaves what it opened open. Must be created within a Solid owner.
 */
export function createOpenerStroke() {
  const stroke = createMenuStroke(
    (element) => element.closest(opened) !== null,
    // The browser takes the lift for a press beside whatever opens during it, and closes a menu it finds open.
    (item) => void setTimeout(() => item.click())
  );
  let holding: AbortController | undefined;
  onCleanup(() => {
    holding?.abort();
    stroke.cancel();
  });

  return (event: PointerEvent) => {
    const button = event.target instanceof Element ? event.target.closest('button') : null;
    if (holding || event.button !== 0 || !button || button.disabled) {
      return;
    }

    const controller = new AbortController();
    holding = controller;
    const options = { capture: true, signal: controller.signal };
    let left = false;
    const end = () => {
      controller.abort();
      holding = undefined;
    };
    const mine = (other: PointerEvent) => other.pointerId === event.pointerId;

    window.addEventListener(
      'pointermove',
      (move) => {
        if (!mine(move)) {
          return;
        }

        if (!left && isOff(button, move)) {
          left = true;
          if (button.getAttribute('aria-expanded') !== 'true') {
            button.click();
            flush();
          }
        }

        if (left) {
          stroke.follow({ x: move.clientX, y: move.clientY });
        }
      },
      options
    );
    window.addEventListener(
      'pointerup',
      (up) => {
        if (mine(up)) {
          end();
          if (left) {
            stroke.release({ x: up.clientX, y: up.clientY }, up.pointerId);
          }
        }
      },
      options
    );
    // A picture on the button, such as a layer's, would be dragged by the browser, which takes the pointer away.
    window.addEventListener('dragstart', (drag) => drag.preventDefault(), options);
    window.addEventListener(
      'pointercancel',
      (cancelled) => {
        if (mine(cancelled)) {
          end();
          stroke.cancel();
        }
      },
      options
    );
  };
}

/** The folders and popups over the board. */
const opened = '[data-owned], [data-keeps-panel]';

/** Whether a press has left `button` for good, not by the slip of a tap. */
function isOff(button: Element, { clientX, clientY }: PointerEvent) {
  const { left, right, top, bottom } = button.getBoundingClientRect();
  return Math.max(left - clientX, clientX - right, top - clientY, clientY - bottom) > slip;
}

const slip = 6;

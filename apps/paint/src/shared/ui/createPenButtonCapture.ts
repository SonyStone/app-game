import { createEventListener } from '@solid-primitives/event-listener';
import type { Accessor } from 'solid-js';

/**
 * Keep native click activation when the pen tip slips just off a button on lift. A longer drag away cancels.
 * Use `data-pen-button` on a button or `data-pen-buttons` on its parent. Flyouts handle drag selection themselves.
 */
export function createPenButtonCapture(editor: Accessor<HTMLElement | undefined>) {
  const buttonAt = (event: MouseEvent) => {
    if (!('pointerType' in event) || event.pointerType !== 'pen' || event.button !== 0) {
      return;
    }

    return event.target instanceof Element
      ? event.target.closest<HTMLButtonElement>('button[data-pen-button], [data-pen-buttons] > button:not([aria-haspopup])')
      : undefined;
  };

  createEventListener(editor, 'pointerdown', (event) => {
    const button = buttonAt(event);
    if (button && !button.disabled && event.isTrusted) {
      button.setPointerCapture(event.pointerId);
    }
  });

  createEventListener(
    editor,
    'click',
    (event) => {
      const button = buttonAt(event);
      if (!button) {
        return;
      }

      const { left, right, top, bottom } = button.getBoundingClientRect();
      const dx = Math.max(0, left - event.clientX, event.clientX - right);
      const dy = Math.max(0, top - event.clientY, event.clientY - bottom);
      if (Math.hypot(dx, dy) > penSlop) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    { capture: true }
  );
}

/** Same tolerance in CSS pixels as a tap on a draggable control. */
const penSlop = 8;

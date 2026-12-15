import { onCleanup } from 'solid-js';

/** Binds a horizontal track or SV square. Ratios are 0–1; square Y grows upward. Create inside a Solid owner. */
export function createTrack(options: {
  /** Current normalized position, read for keyboard stepping. */
  value: () => { x: number; y?: number };
  /** Reports clamped coordinates immediately on press, move, release or arrow keys. */
  onInput: (value: { x: number; y?: number }) => void;
  /** Include upward-positive Y and independent vertical keys; defaults to false. */
  square?: boolean;
}) {
  let active: { id: number; element: HTMLElement } | undefined;

  function release() {
    const previous = active;
    active = undefined;

    if (previous?.element.hasPointerCapture(previous.id)) {
      previous.element.releasePointerCapture(previous.id);
    }
  }

  onCleanup(release);

  function pick(event: PointerEvent & { currentTarget: HTMLElement }) {
    const rect = event.currentTarget.getBoundingClientRect();

    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }

    options.onInput({
      x: clamp((event.clientX - rect.left) / rect.width),
      ...(options.square ? { y: clamp(1 - (event.clientY - rect.top) / rect.height) } : {})
    });
  }

  return {
    tabindex: 0,
    onPointerDown(event: PointerEvent & { currentTarget: HTMLElement }) {
      if (event.button !== 0 || active) {
        return;
      }

      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      active = { id: event.pointerId, element: event.currentTarget };
      event.currentTarget.setPointerCapture(event.pointerId);
      pick(event);
    },
    onPointerMove(event: PointerEvent & { currentTarget: HTMLElement }) {
      if (active?.id === event.pointerId) {
        pick(event);
      }
    },
    onPointerUp(event: PointerEvent & { currentTarget: HTMLElement }) {
      if (active?.id === event.pointerId) {
        pick(event);
        release();
      }
    },
    onPointerCancel(event: PointerEvent) {
      if (active?.id === event.pointerId) {
        release();
      }
    },
    onLostPointerCapture(event: PointerEvent) {
      if (active?.id === event.pointerId) {
        active = undefined;
      }
    },
    onKeyDown(event: KeyboardEvent) {
      const next = stepTrack(options.value(), event.key, event.shiftKey, options.square);

      if (next) {
        event.preventDefault();
        options.onInput(next);
      }
    }
  };
}

/** Arrows step by 1%, Shift by 10%. In a square, vertical arrows change Y rather than X. */
export function stepTrack(value: { x: number; y?: number }, key: string, shift = false, square = false) {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) {
    return undefined;
  }

  const step = (shift ? 0.1 : 0.01) * (key === 'ArrowLeft' || key === 'ArrowDown' ? -1 : 1);

  if (square && (key === 'ArrowUp' || key === 'ArrowDown')) {
    return { ...value, y: clamp((value.y ?? 0) + step) };
  }

  return { ...value, x: clamp(value.x + step) };
}

function clamp(value: number) {
  return Math.min(1, Math.max(0, value));
}

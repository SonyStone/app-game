import { makeEventListener } from '@solid-primitives/event-listener';
import { createSignal, onCleanup, type Accessor } from 'solid-js';

/** Controlled frame slider. Loaded ranges use inclusive frame endpoints. */
export type ScrubberOptions = {
  /** Frame count; valid indices are zero through frames minus one. */
  frames: Accessor<number>;
  /** Authoritative frame, updated synchronously by onSeek. */
  current: Accessor<number>;
  /** Disjoint buffered ranges; gaps remain visible and seekable. */
  loaded: Accessor<readonly (readonly [number, number])[]>;
  /** Pause here; return a callback to restore prior playback on release or cancellation. Never called on disposal. */
  onScrubStart?: () => void | (() => void);
  /** Receives a bounded integer frame for pointer and keyboard input. */
  onSeek: (frame: number) => void;
};

/** Create under a Solid owner. Spread track onto a labelled element; give it touch-action: none. */
export function createScrubber(options: ScrubberOptions) {
  const [scrubbing, setScrubbing] = createSignal(false);
  let active: { id: number; element: HTMLElement; finish: void | (() => void) } | undefined;
  const last = () => Math.max(0, Math.floor(options.frames()) - 1);
  const value = () => clampFrame(options.current(), options.frames());
  const fraction = () => (last() > 0 ? value() / last() : 0);
  const buffered = () => {
    if (options.frames() < 1) {
      return [];
    }

    return options.loaded().flatMap(([start, end]) => {
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end < 0 || start > last()) {
        return [];
      }

      const count = Math.max(1, Math.floor(options.frames()));
      return [{ left: Math.max(0, start) / count, width: (Math.min(last(), end) + 1 - Math.max(0, start)) / count }];
    });
  };

  function seekAt(event: PointerEvent, element: HTMLElement) {
    const frame = frameAt(event.clientX, element.getBoundingClientRect(), options.frames());
    if (frame !== undefined) {
      options.onSeek(frame);
    }
  }

  function end() {
    const previous = active;
    active = undefined;
    release(previous);
    setScrubbing(false);
    previous?.finish?.();
  }

  makeEventListener(window, 'pointermove', (event) => {
    if (active?.id === event.pointerId) {
      seekAt(event, active.element);
    }
  });
  makeEventListener(window, 'pointerup', (event) => {
    if (active?.id === event.pointerId) {
      seekAt(event, active.element);
      end();
    }
  });
  makeEventListener(window, 'pointercancel', (event) => {
    if (active?.id === event.pointerId) {
      end();
    }
  });
  makeEventListener(window, 'blur', () => {
    if (active) {
      end();
    }
  });
  onCleanup(() => {
    const previous = active;
    active = undefined;
    release(previous);
  });

  return {
    value,
    fraction,
    buffered,
    scrubbing,
    track: {
      role: 'slider',
      tabindex: 0,
      'aria-valuemin': 0,
      get 'aria-valuemax'() {
        return last();
      },
      get 'aria-valuenow'() {
        return value();
      },
      get 'aria-valuetext'() {
        return `Frame ${value()} of ${last()}`;
      },
      get 'aria-disabled'() {
        return options.frames() < 1 ? 'true' : 'false';
      },
      onPointerDown(event: PointerEvent & { currentTarget: HTMLElement }) {
        if (
          active ||
          event.button !== 0 ||
          frameAt(event.clientX, event.currentTarget.getBoundingClientRect(), options.frames()) === undefined
        ) {
          return;
        }

        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        active = { id: event.pointerId, element: event.currentTarget, finish: options.onScrubStart?.() };
        if (event.currentTarget.hasPointerCapture?.(event.pointerId) === false && event.isTrusted) {
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        setScrubbing(true);
        seekAt(event, event.currentTarget);
      },
      onLostPointerCapture(event: PointerEvent) {
        if (active?.id === event.pointerId) {
          end();
        }
      },
      onKeyDown(event: KeyboardEvent) {
        const step = event.shiftKey ? 10 : 1;
        const next = {
          ArrowLeft: value() - step,
          ArrowDown: value() - step,
          ArrowRight: value() + step,
          ArrowUp: value() + step,
          Home: 0,
          End: last()
        }[event.key];
        if (next === undefined || options.frames() < 1) {
          return;
        }

        event.preventDefault();
        options.onSeek(clampFrame(next, options.frames()));
      }
    }
  } as const;
}

/** Map viewport coordinates to the nearest frame. Tracks under one CSS pixel and empty clips cannot seek. */
export function frameAt(clientX: number, rect: { left: number; width: number }, frames: number) {
  if (
    !Number.isFinite(clientX) ||
    !Number.isFinite(rect.left) ||
    !Number.isFinite(rect.width) ||
    rect.width < 1 ||
    !Number.isFinite(frames) ||
    frames < 1
  ) {
    return undefined;
  }

  return clampFrame(((clientX - rect.left) / rect.width) * (Math.floor(frames) - 1), frames);
}

/** Round a frame to an integer and clamp it to a zero-based clip. Empty clips expose zero. */
export function clampFrame(frame: number, frames: number) {
  return Math.max(0, Math.min(Math.max(0, Math.floor(frames) - 1), Number.isFinite(frame) ? Math.round(frame) : 0));
}

function release(active: { id: number; element: HTMLElement } | undefined) {
  if (active?.element.hasPointerCapture?.(active.id)) {
    active.element.releasePointerCapture(active.id);
  }
}

import { makeEventListener } from '@solid-primitives/event-listener';
import { createSignal, onCleanup } from 'solid-js';

/** Reactive saved value and scrub policy. Bounds must be ordered, step positive, and log values positive. */
export type ScrubOptions = {
  /** Authoritative saved value. Live previews must not overwrite it. */
  value: () => number;
  /** Lower bound; absent for an unbounded field. */
  min?: number;
  /** Upper bound, exclusive when wrapping. */
  max?: number;
  /** Rounding and arrow increment, defaults to 1. */
  step?: number;
  /** Linear by default; log requires positive values. */
  scale?: 'linear' | 'log';
  /** Unbounded linear units per pixel; defaults to step. Bounded fields cross their range in 240 px. */
  rate?: number;
  /** Wrap into [min, max), for angles. Requires both bounds. */
  wrap?: boolean;
  /** Disables new input; false by default. */
  disabled?: () => boolean;
  /** Preview only. Cancellation calls onCancel, falling back to onInput. */
  onInput?: (value: number) => void;
  /** Restore the gesture start or authoritative value after cancellation or refusal. */
  onCancel?: (value: number) => void;
  /** One save per gesture, typed entry, or arrow press. False or rejection restores the saved value. */
  onChange: (value: number) => void | boolean | Promise<void | boolean>;
};

/**
 * Bind `input` to a text input and give it an accessible name and `touch-action: none`.
 * A 3 px horizontal dead zone separates tap-to-type from captured scrubbing. Log drags double in 50 px;
 * each 60 px away from the field reduces sensitivity. Shift multiplies movement and arrow steps by ten.
 * Pending saves block new edits. Owner disposal releases capture and ignores late saves without writing signals.
 */
export function createScrub(options: ScrubOptions) {
  const [draft, setDraft] = createSignal<number>();
  const [editing, setEditing] = createSignal(false);
  const [scrubbing, setScrubbing] = createSignal(false);
  const [pending, setPending] = createSignal(false);
  let element: HTMLInputElement | undefined;
  let alive = true;
  let saving = false;
  let typing = false;
  let preview: number | undefined;
  let press: { id: number; x: number; lastX: number; raw: number; start: number; dragged: boolean } | undefined;
  const step = options.step ?? 1;
  const shown = () => draft() ?? options.value();
  const blocked = () => saving || !alive || Boolean(options.disabled?.());
  const fill = () =>
    options.min !== undefined && options.max !== undefined
      ? Math.max(0, Math.min(1, (shown() - options.min) / (options.max - options.min || 1)))
      : 0;

  const input = {
    ref: (node: HTMLInputElement) => {
      element = node;
    },
    role: 'spinbutton' as const,
    inputmode: 'decimal' as const,
    get value() {
      return String(shown());
    },
    get readOnly() {
      return !editing() || pending();
    },
    get disabled() {
      return Boolean(options.disabled?.());
    },
    get 'aria-valuenow'() {
      return shown();
    },
    get 'aria-valuemin'() {
      return options.min;
    },
    get 'aria-valuemax'() {
      return options.max;
    },
    get 'aria-busy'() {
      return pending() ? ('true' as const) : ('false' as const);
    },
    onPointerDown(event: PointerEvent) {
      if (blocked() || press || typing || event.button !== 0) {
        return;
      }
      event.preventDefault();
      element?.setPointerCapture(event.pointerId);
      press = {
        id: event.pointerId,
        x: event.clientX,
        lastX: event.clientX,
        raw: options.value(),
        start: options.value(),
        dragged: false
      };
    },
    onPointerMove(event: PointerEvent) {
      if (press?.id !== event.pointerId) {
        return;
      }
      if (!press.dragged && Math.abs(event.clientX - press.x) < 3) {
        return;
      }
      press.dragged = true;
      setScrubbing(true);
      const rect = element!.getBoundingClientRect();
      const away = Math.max(0, Math.abs(event.clientY - (rect.top + rect.height / 2)) - rect.height);
      const moved = ((event.clientX - press.lastX) * (event.shiftKey ? 10 : 1)) / (1 + away / 60);
      press.lastX = event.clientX;
      press.raw =
        options.scale === 'log'
          ? Math.max(options.min && options.min > 0 ? options.min : step, press.raw) * 2 ** (moved / 50)
          : press.raw +
            moved *
              (options.min !== undefined && options.max !== undefined
                ? (options.max - options.min) / 240
                : (options.rate ?? step));
      const next = settleScrub(press.raw, options);
      if (next !== preview) {
        preview = next;
        setDraft(next);
        options.onInput?.(next);
      }
    },
    onPointerUp(event: PointerEvent) {
      if (press?.id !== event.pointerId) {
        return;
      }
      const previous = release()!;
      setScrubbing(false);
      if (previous.dragged) {
        void commit(preview ?? previous.start);
      } else if (element) {
        typing = true;
        setEditing(true);
        element.readOnly = false;
        element.focus({ preventScroll: true });
        element.select();
      }
    },
    onPointerCancel(event: PointerEvent) {
      if (press?.id === event.pointerId) {
        cancel();
      }
    },
    onLostPointerCapture(event: PointerEvent) {
      if (press?.id === event.pointerId) {
        cancel();
      }
    },
    onFocus() {
      if (!blocked() && !press) {
        typing = true;
        setEditing(true);
      }
    },
    onBlur: commitText,
    onKeyDown(event: KeyboardEvent) {
      if (blocked()) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        cancel();
        element?.blur();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        commitText();
        element?.blur();
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        const text = Number(element?.value.replace(',', '.'));
        void commit(
          (typing && Number.isFinite(text) ? text : options.value()) +
            (event.key === 'ArrowUp' ? 1 : -1) * step * (event.shiftKey ? 10 : 1)
        );
      }
    }
  };

  if (typeof window !== 'undefined') {
    makeEventListener(window, 'blur', cancel);
    makeEventListener(window, 'keydown', (event) => {
      if (press && event.key === 'Escape') {
        event.preventDefault();
        cancel();
      }
    });
  }
  onCleanup(() => {
    alive = false;
    release();
    element = undefined;
  });
  return { input, shown, fill, editing, scrubbing, pending, cancel };

  function release() {
    const previous = press;
    press = undefined;
    if (previous && element?.hasPointerCapture(previous.id)) {
      element.releasePointerCapture(previous.id);
    }
    return previous;
  }

  function reset() {
    preview = undefined;
    typing = false;
    setDraft(undefined);
    setEditing(false);
    setScrubbing(false);
    if (element) {
      element.value = String(options.value());
    }
  }

  function cancel() {
    const previous = release();
    if (saving || !alive) {
      return;
    }
    reset();
    if (previous?.dragged) {
      (options.onCancel ?? options.onInput)?.(previous.start);
    }
  }

  async function commit(value: number) {
    if (blocked()) {
      return;
    }
    typing = false;
    setEditing(false);
    const next = settleScrub(value, options);
    if (next === options.value()) {
      reset();
      return;
    }
    saving = true;
    setPending(true);
    setDraft(next);
    let accepted: boolean;
    try {
      accepted = (await options.onChange(next)) !== false;
    } catch {
      accepted = false;
    }
    if (!alive) {
      return;
    }
    saving = false;
    setPending(false);
    reset();
    if (element && document.activeElement === element) {
      typing = true;
      setEditing(true);
    }
    if (!accepted) {
      (options.onCancel ?? options.onInput)?.(options.value());
    }
  }

  function commitText() {
    if (!typing || !element) {
      return;
    }
    const text = element.value.trim().replace(',', '.');
    const value = Number(text);
    if (!text || !Number.isFinite(value)) {
      reset();
      return;
    }
    void commit(value);
  }
}

/** Round to step, strip binary noise including exponent steps, then clamp or wrap into [min, max). */
export function settleScrub(value: number, options: Pick<ScrubOptions, 'step' | 'min' | 'max' | 'wrap'>) {
  const step = options.step ?? 1;
  const rounded = Number((Math.round(value / step) * step).toPrecision(15));
  const { min, max } = options;
  if (options.wrap && min !== undefined && max !== undefined && max > min) {
    return Number((min + ((((rounded - min) % (max - min)) + max - min) % (max - min))).toPrecision(15));
  }
  return Math.min(max ?? Infinity, Math.max(min ?? -Infinity, rounded));
}

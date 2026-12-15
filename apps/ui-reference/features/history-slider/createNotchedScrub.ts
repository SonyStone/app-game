import { createSignal, type Accessor } from 'solid-js';

/**
 * Discrete history navigation. Count includes the initial state; current is a zero-based index.
 * Call begin before a gesture, goTo for each target and end on release or cancellation.
 * onStep receives signed relative deltas synchronously, after the local notch advances.
 * Engine replies may lag during a gesture: they never replace its last requested notch.
 * end returns display ownership to current; the caller must settle queued engine work before
 * starting another gesture. Cancellation ends tracking, but does not reverse steps already sent.
 */
export function createNotchedScrub(options: {
  count: Accessor<number>;
  current: Accessor<number>;
  onStep: (delta: number) => void;
}) {
  const [asked, setAsked] = createSignal<number>();
  // Commands can arrive in one Solid batch, before signal reads publish the last write.
  let requested: number | undefined;
  const maximum = () => Math.max(0, Math.floor(options.count()) - 1);
  const clamp = (value: number) => Math.min(maximum(), Math.max(0, Math.round(value)));
  const position = () => clamp(asked() ?? options.current());

  /** Starts a session from the authoritative current state. */
  function begin() {
    requested = clamp(options.current());
    setAsked(requested);
  }

  /** Requests only the difference from the last requested notch, ignoring repeated positions. */
  function goTo(notch: number) {
    if (!Number.isFinite(notch)) {
      return;
    }

    const next = clamp(notch);
    const delta = next - clamp(requested ?? options.current());
    if (delta !== 0) {
      requested = next;
      setAsked(next);
      options.onStep(delta);
    }
  }

  /** Maps a viewport x coordinate onto the nearest notch, with clamped ends and a CSS-pixel inset. */
  function notchAt(x: number, left: number, width: number, inset = 18) {
    const length = width - inset * 2;
    if (length <= 0 || maximum() === 0) {
      return 0;
    }

    return clamp(((x - left - inset) / length) * maximum());
  }

  return {
    position,
    maximum,
    fraction: () => (maximum() > 0 ? position() / maximum() : 0),
    begin,
    goTo,
    notchAt,
    /** Ends the session and shows the engine's current position again. */
    end: () => {
      requested = undefined;
      setAsked(undefined);
    }
  };
}

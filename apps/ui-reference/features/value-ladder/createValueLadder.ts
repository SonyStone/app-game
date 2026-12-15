import { createSignal, onCleanup } from 'solid-js';

/** Controlled numeric preview. Bounds and steps are fixed for this controller's lifetime. */
export type ValueLadderOptions = {
  value: () => number;
  /** Receives live changes and the initial value again on cancellation. */
  onInput: (value: number) => void;
  /** Runs once on release, never on cancellation. */
  onCommit?: (value: number) => void;
  min?: number;
  max?: number;
};

/**
 * Headless precision ladder. Coordinates are local to the caller's positioned box.
 * Vertical movement selects a row anywhere horizontally; each complete 10 px horizontal
 * movement applies that row's step. Partial ticks survive a row change; prior ticks never rescale.
 * The caller owns capture and DOM listeners. Disposal drops the gesture without writing signals or callbacks.
 */
export function createValueLadder(options: ValueLadderOptions) {
  const [position, setPosition] = createSignal<{ x: number; y: number; rowHeight: number }>();
  const [row, setRow] = createSignal(2);
  let gesture:
    | { id: number; initial: number; value: number; x: number; remainder: number; top: number; rowHeight: number }
    | undefined;
  const clamp = (value: number) => Math.min(options.max ?? Infinity, Math.max(options.min ?? -Infinity, value));

  function begin(point: { x: number; y: number }, box: { width: number; height: number }, id: number) {
    if (gesture) {
      return false;
    }

    const rowHeight = Math.min(28, Math.max(1, (box.height - 16) / ladderSteps.length));
    const x = Math.max(8, Math.min(box.width - 64, point.x - 28));
    const y = Math.max(8, Math.min(box.height - 8 - rowHeight * ladderSteps.length, point.y - rowHeight * 2.5));
    const initial = options.value();
    gesture = { id, initial, value: initial, x: point.x, remainder: 0, top: y, rowHeight };
    setPosition({ x, y, rowHeight });
    setRow(Math.max(0, Math.min(4, Math.floor((point.y - y) / rowHeight))));
    return true;
  }

  function move(point: { x: number; y: number }, id: number) {
    if (!gesture || gesture.id !== id) {
      return;
    }

    const selected = Math.max(0, Math.min(4, Math.floor((point.y - gesture.top) / gesture.rowHeight)));
    setRow(selected);
    gesture.remainder += point.x - gesture.x;
    gesture.x = point.x;
    const ticks = Math.trunc(gesture.remainder / 10);
    gesture.remainder -= ticks * 10;
    if (ticks !== 0) {
      gesture.value = clamp(Number((gesture.value + ticks * ladderSteps[selected]!).toFixed(8)));
      options.onInput(gesture.value);
    }
  }

  function finish(id: number, cancel = false) {
    if (!gesture || gesture.id !== id) {
      return false;
    }

    const previous = gesture;
    gesture = undefined;
    setPosition(undefined);
    if (cancel) {
      options.onInput(previous.initial);
    } else {
      options.onCommit?.(previous.value);
    }
    return true;
  }

  /** Keyboard or typed edit, clamped like pointer edits. Ignored while a gesture is active. */
  function change(value: number) {
    if (gesture || !Number.isFinite(value)) {
      return;
    }

    const next = clamp(value);
    options.onInput(next);
    options.onCommit?.(next);
  }

  onCleanup(() => {
    gesture = undefined;
  });
  return { position, row, begin, move, finish, change };
}

/** Coarse to fine, in value units per complete 10 px tick. */
export const ladderSteps = [100, 10, 1, 0.1, 0.01] as const;

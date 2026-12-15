import type { PaintCommand } from '@app-game/paint-core/protocol';
import type { SelectionSummary } from '@app-game/paint-core/selectionMask';
import { makeTimer } from '@solid-primitives/timer';
import { createMemo, createSignal, onCleanup } from 'solid-js';

/**
 * Watches brush and eraser strokes sent to the engine while a bounded selection is active. When a stroke finishes
 * completely outside the selection bounds (so nothing visibly painted on the canvas), `notice` becomes true so the UI
 * can explain why nothing appeared and offer a one-tap Deselect button. Automatically clears when the user deselects,
 * paints inside the selection, or after {@link outsideSelectionNoticeMs}. Must be created within a Solid owner.
 */
export function createSelectionGuard(options: {
  /** Current selection summary reported by the engine. */
  summary: () => SelectionSummary;
}) {
  const [flagged, setFlagged] = createSignal(false);
  let clearTimer: (() => void) | undefined;
  let stroke:
    | {
        bounds: NonNullable<SelectionSummary['bounds']>;
        reach: number;
        touched: boolean;
      }
    | undefined;

  onCleanup(() => clearTimer?.());

  const notice = createMemo(() => flagged() && options.summary().selected && !options.summary().inverted);

  /** Inspects a stroke command (`begin`, `samples`, `end`, `cancel`) to see whether it touched the active selection. */
  function observe(command: PaintCommand) {
    if (command.type === 'begin') {
      const current = options.summary();
      if (!current.selected || current.inverted || !current.bounds) {
        stroke = undefined;
        return;
      }

      const reach = Math.max(command.brush.size / 2, 4);
      stroke = {
        bounds: current.bounds,
        reach,
        touched: touches(command.samples, current.bounds, reach)
      };
      if (stroke.touched) {
        dismiss();
      }

      return;
    }

    if (command.type === 'samples') {
      if (stroke && !stroke.touched && touches(command.samples, stroke.bounds, stroke.reach)) {
        stroke.touched = true;
        dismiss();
      }

      return;
    }

    if (command.type === 'cancel') {
      stroke = undefined;
      return;
    }

    if (command.type === 'end') {
      const finished = stroke;
      stroke = undefined;
      if (finished && !finished.touched && options.summary().selected && !options.summary().inverted) {
        clearTimer?.();
        setFlagged(true);
        clearTimer = makeTimer(() => setFlagged(false), outsideSelectionNoticeMs, setTimeout);
      }
    }
  }

  /** Hides the notice immediately. */
  function dismiss() {
    clearTimer?.();
    setFlagged(false);
  }

  return { notice, observe, dismiss };
}

/** How long the outside-selection notice stays visible after a missed stroke, in milliseconds. */
export const outsideSelectionNoticeMs = 6000;

function touches(
  samples: readonly { x: number; y: number }[],
  bounds: NonNullable<SelectionSummary['bounds']>,
  reach: number
) {
  const left = bounds.left - reach;
  const right = bounds.right + reach;
  const top = bounds.top - reach;
  const bottom = bounds.bottom + reach;
  return samples.some((sample) => sample.x >= left && sample.x <= right && sample.y >= top && sample.y <= bottom);
}

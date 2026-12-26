import type { Brush } from '@app-game/paint-core/brush';
import type { OperationSettlement } from '@app-game/paint-core/operations/document';
import { createEffect, createSignal, latest } from 'solid-js';

/**
 * Lets the latest stroke on the drawing show the edits of its brush: while `follow` runs, every change of the brush's
 * settings draws that stroke again. Only a stroke drawn with the preset being edited follows, so that editing a pencil
 * never turns a line of ink into pencil, and it keeps the colors it was drawn with. The engine refuses once anything
 * else changed the drawing; the stroke then stops following until the next one.
 *
 * One redrawing runs at a time. While it does, only the newest settings wait, so a dragged slider skips what the engine
 * has no time to show and always ends at the value it was let go at.
 */
export function createStrokeRedraw(options: {
  brush: () => Brush;
  preset: () => string;
  /** Draws the latest stroke again with `brush`, or without one as it was first drawn. */
  redraw: (brush?: Brush) => Promise<Pick<OperationSettlement, 'status'>>;
}) {
  const [stroke, setStroke] = createSignal<{ preset: string; brush: Brush } | undefined>();
  let running = false;
  let next: { brush?: Brush } | undefined;

  return {
    /** Notes the brush of a stroke as it begins. Strokes of another brush, as the pen's eraser end, follow nothing. */
    begun(brush: Brush) {
      next = undefined;
      setStroke(brush === latest(options.brush) ? { preset: latest(options.preset), brush } : undefined);
    },
    /** Whether the latest stroke shows the edits of the brush in use; reactive. */
    follows: () => stroke()?.preset === options.preset(),
    /** Draws the stroke again on every change of the brush's settings, for as long as the calling owner lives. */
    follow() {
      createEffect(
        () => ({ preset: options.preset(), brush: options.brush(), stroke: stroke() }),
        (now, before) => {
          // Another preset or a new stroke is where the brush's edits start from, not an edit.
          if (before && now.stroke && now.stroke === before.stroke && now.preset === before.preset &&
            now.stroke.preset === now.preset && !sameSettings(now.brush, before.brush)) {
            const { color, backgroundColor } = now.stroke.brush;
            request({ brush: { ...now.brush, color, backgroundColor } });
          }
        }
      );
    },
    /**
     * Gives the latest stroke back the look it was drawn with, as Cancel does, if it followed the brush. Settings put
     * back in the same turn do not draw it again.
     */
    restore() {
      const followed = latest(stroke);
      if (followed && followed.preset === latest(options.preset)) {
        setStroke({ ...followed });
        request({});
      }
    }
  };

  function request(wanted: { brush?: Brush }) {
    next = wanted;
    if (!running) {
      void run();
    }
  }

  async function run() {
    running = true;
    try {
      while (next) {
        const { brush } = next;
        next = undefined;
        const { status } = await options.redraw(brush);
        if (status === 'refused' && !next) {
          setStroke(undefined);
        }
      }
    } finally {
      running = false;
    }
  }
}

/** Whether two brushes draw alike but for their colors. A brush's settings are replaced, never changed in place. */
function sameSettings(a: Brush, b: Brush) {
  return (Object.keys({ ...a, ...b }) as (keyof Brush)[]).every(
    (key) => key === 'color' || key === 'backgroundColor' || a[key] === b[key]
  );
}

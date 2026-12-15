import { createSignal } from 'solid-js';

/** Anchor-relative adjustment of two independent values. Create within a Solid owner. */
export function createDragAdjust(options: {
  /** Read once at contact. Bounds must be ordered, step positive, exponential values positive. */
  axes: Record<'x' | 'y', { value: () => number; min: number; max: number; step: number }>;
  /** Signed CSS pixels per doubling or per one unit. Negative pixels reverse the direction. */
  scale: Record<'x' | 'y', { kind: 'exponential' | 'linear'; pixels: number }>;
  /** Live bounded, rounded values. Both axes update together; there is no axis lock. */
  onChange: (values: { x: number; y: number }) => void;
}) {
  const [anchor, setAnchor] = createSignal<{ x: number; y: number }>();
  let contact: { point: { x: number; y: number }; values: { x: number; y: number }; id: number } | undefined;

  return {
    anchor,
    /** Snapshot the original values and point; ignore a second contact until the first ends. */
    begin(point: { x: number; y: number }, id: number) {
      if (contact) {
        return false;
      }

      contact = { point: { ...point }, values: { x: options.axes.x.value(), y: options.axes.y.value() }, id };
      setAnchor({ ...point });
      return true;
    },
    /** Recompute from the original contact, including after hitting a clamp. Ignore foreign pointers. */
    move(point: { x: number; y: number }, id: number) {
      if (!contact || contact.id !== id) {
        return;
      }

      const value = (axis: 'x' | 'y') => {
        const { min, max, step } = options.axes[axis];
        const { kind, pixels } = options.scale[axis];
        const delta = (point[axis] - contact!.point[axis]) / pixels;
        const initial = contact!.values[axis];
        const raw = kind === 'exponential' ? initial * 2 ** delta : initial + delta;
        return Math.min(max, Math.max(min, Number((Math.round(raw / step) * step).toPrecision(12))));
      };
      options.onChange({ x: value('x'), y: value('y') });
    },
    /** Hide feedback and retain live values, even on interruption, matching Paint. No rollback. */
    end(id: number) {
      if (!contact || contact.id !== id) {
        return;
      }

      contact = undefined;
      setAnchor(undefined);
    }
  };
}

/**
 * A value that a stroke of the pen menu can take along: the menu is called with the pen's side button, and the same
 * stroke, before the button is let go, slides the value. The stroke's events belong to the menu, so a control hears of
 * it here rather than from the pointer.
 */
export type StrokeValue = {
  /** Whether the value grows upwards rather than to the right. */
  vertical: () => boolean;
  /** The stroke takes the value; false when it cannot be changed now. */
  begin: () => boolean;
  /** How far the stroke has moved since, in CSS pixels. */
  move: (delta: { x: number; y: number }) => void;
  /** The button was let go: the value stays. */
  end: () => void;
  /** The stroke went elsewhere or was interrupted: the value returns to what it was. */
  cancel: () => void;
};

/** Lets strokes over `element` take `value`, for as long as the element is there. */
export function offerStrokeValue(element: Element, value: StrokeValue) {
  values.set(element, value);
}

/** The value offered by `element` or the nearest element around it, with the element that offers it. */
export function strokeValueAt(element: Element | null) {
  for (let at = element; at; at = at.parentElement) {
    const value = values.get(at);
    if (value) {
      return { element: at, value };
    }
  }

  return undefined;
}

const values = new WeakMap<Element, StrokeValue>();

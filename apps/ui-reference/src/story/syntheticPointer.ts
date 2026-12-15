/**
 * A pointer that a story drives through a demo with real DOM events: pointer events, the mouse events a mouse adds
 * to them, and the click that ends a press. The demo cannot tell it from a person, except that `isTrusted` is false
 * and CSS `:hover` does not follow it.
 *
 * Events go to the element under the point within `stage`, or to the element that captured the pointer: browsers
 * refuse `setPointerCapture` for a pointer they do not know, so `emulatePointerCapture` makes capture work for
 * synthetic pointers as it does for real ones.
 *
 * A finger, or a pen without `hovers`, leaves the page when it lifts; a mouse and a hovering pen stay over it. A
 * second finger of a gesture is not `isPrimary`. `modifiers` is read at every event, as the keys a person holds.
 * Without `clicks`, a release sends no click, as for the fingers of a pinch or a multi-finger tap.
 */
export function createSyntheticPointer(options: {
  stage: HTMLElement;
  kind: PointerKind;
  pointerId: number;
  isPrimary?: boolean;
  hovers?: boolean;
  clicks?: boolean;
  modifiers?: () => Modifiers;
  /** The pressure of a press, read at every event; 0.5 by default, as browsers report for a mouse button. */
  pressure?: () => number;
}) {
  const { stage, kind, pointerId, isPrimary = true, clicks = true, modifiers = () => noModifiers } = options;
  const pressure = options.pressure ?? (() => 0.5);
  const hovers = kind === 'mouse' || (options.hovers ?? false);
  emulatePointerCapture();
  let over: Element | undefined;
  let pressedOn: Element | undefined;
  let pressed = false;
  /** The button of the current press: 0 for the main one, 2 for a mouse's right button or a pen's barrel button. */
  let button: PointerButton = 0;

  const targetAt = (point: Point) => captures.get(pointerId)?.element ?? hitTest(stage, point) ?? stage;
  const fire = (target: Element, type: string, point: Point, init: { relatedTarget?: Element | null } = {}) => {
    const bubbles = !type.endsWith('enter') && !type.endsWith('leave');
    const base = {
      bubbles,
      cancelable: bubbles,
      composed: true,
      clientX: point.x,
      clientY: point.y,
      screenX: window.screenX + point.x,
      screenY: window.screenY + point.y,
      ...modifiers(),
      button: /down|up|contextmenu/.test(type) ? button : type === 'click' ? 0 : -1,
      buttons: pressed ? (button === 2 ? 2 : 1) : 0,
      detail: type === 'click' ? 1 : 0,
      relatedTarget: init.relatedTarget ?? null,
      view: window
    };
    if (type.startsWith('pointer') || type === 'lostpointercapture') {
      target.dispatchEvent(
        new PointerEvent(type, {
          ...base,
          pointerId,
          pointerType: kind,
          isPrimary,
          pressure: pressed ? pressure() : 0,
          width: kind === 'touch' ? 24 : 1,
          height: kind === 'touch' ? 24 : 1
        })
      );
    } else {
      target.dispatchEvent(new MouseEvent(type, base));
    }
  };
  const fireBoth = (
    target: Element,
    type: 'over' | 'enter' | 'move' | 'down' | 'up' | 'out' | 'leave',
    point: Point,
    related?: Element
  ) => {
    fire(target, `pointer${type}`, point, { relatedTarget: related });
    if (kind === 'mouse') {
      fire(target, `mouse${type}`, point, { relatedTarget: related });
    }
  };

  /** `element` and its ancestors up to the stage, innermost first: the elements a pointer over it is inside. */
  const inside = (element: Element) => {
    const chain: Element[] = [];
    for (let current: Element | null = element; current; current = current.parentElement) {
      chain.push(current);
      if (current === stage) {
        break;
      }
    }

    return chain;
  };
  /** As browsers do, `leave` goes to every element the pointer is no longer inside, innermost first. */
  const leave = (from: Element, to: Element | undefined, point: Point) => {
    for (const element of inside(from)) {
      if (to && element.contains(to)) {
        break;
      }

      fireBoth(element, 'leave', point, to);
    }
  };
  /** As browsers do, `enter` goes to every element the pointer is newly inside, outermost first. */
  const enter = (to: Element, from: Element | undefined, point: Point) => {
    for (const element of inside(to).reverse()) {
      if (!from || !element.contains(from)) {
        fireBoth(element, 'enter', point, from);
      }
    }
  };

  return {
    /** Moves the pointer to `point`, in viewport pixels, announcing the element it enters and leaves. */
    move(point: Point) {
      const target = targetAt(point);
      if (target !== over) {
        if (over) {
          fireBoth(over, 'out', point, target);
          leave(over, target, point);
        }

        fireBoth(target, 'over', point, over);
        enter(target, over, point);
        over = target;
      }

      fireBoth(target, 'move', point);
    },
    /**
     * Presses at `point` with `pressButton`: the main button by default, or 2 for a mouse's right button or a pen's
     * barrel button, which also opens the context menu, as on macOS, instead of clicking on release.
     */
    down(point: Point, pressButton: PointerButton = 0) {
      const target = targetAt(point);
      pressed = true;
      button = pressButton;
      pressedOn = target;
      fireBoth(target, 'down', point);
      if (button === 2) {
        fire(target, 'contextmenu', point);
      }
    },
    /** Releases at `point`, releasing capture, then clicks if the press began and ended on the same element. */
    up(point: Point) {
      const target = targetAt(point);
      pressed = false;
      fireBoth(target, 'up', point);
      const captured = captures.get(pointerId);
      if (captured) {
        captures.delete(pointerId);
        fire(captured.element, 'lostpointercapture', point);
      }

      if (button === 2 || !clicks) {
        button = 0;
        pressedOn = undefined;
        return;
      }

      // As browsers do, the click goes to the nearest element that contains both where the press began and ended.
      const under = hitTest(stage, point);
      let common: Element | null = pressedOn ?? null;
      while (common && under && !common.contains(under)) {
        common = common.parentElement;
      }

      if (common && stage.contains(common)) {
        fire(common, 'click', point);
      }

      pressedOn = undefined;
      if (!hovers && over) {
        fireBoth(over, 'out', point);
        leave(over, undefined, point);
        over = undefined;
      }
    },
    /**
     * Turns a wheel at `point` by `delta` pixels, as a mouse wheel or a trackpad's two-finger scroll does. Unless a
     * listener prevents it, the nearest box that can scroll that way scrolls, as the browser would for a real wheel.
     */
    wheel(point: Point, delta: Point) {
      const target = hitTest(stage, point) ?? stage;
      const scrolls = target.dispatchEvent(
        new WheelEvent('wheel', {
          ...modifiers(),
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX: point.x,
          clientY: point.y,
          deltaX: delta.x,
          deltaY: delta.y,
          deltaMode: WheelEvent.DOM_DELTA_PIXEL,
          view: window
        })
      );
      if (scrolls) {
        scrollerOf(target, delta, stage)?.scrollBy({ left: delta.x, top: delta.y, behavior: 'instant' });
      }
    },
    /** Forgets the pointer: ends its capture without events, for a story that stops midway. */
    dispose() {
      captures.delete(pointerId);
    }
  };
}

export type Point = { x: number; y: number };

/** The modifier keys held during a pointer event, as `MouseEvent` reports them. */
export type Modifiers = { shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean };

const noModifiers: Modifiers = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false };

/** A pressed button as `PointerEvent.button` numbers it: 0 the main button, 2 the secondary or barrel button. */
export type PointerButton = 0 | 2;

/** The kinds of pointer a story can use; `pen` draws like `touch` but reports `pointerType: 'pen'`. */
export type PointerKind = 'mouse' | 'touch' | 'pen';

/** The nearest element from `element` up to `stage` that can still scroll by `delta`, if any. */
function scrollerOf(element: Element, delta: Point, stage: HTMLElement) {
  for (let current: Element | null = element; current && stage.contains(current); current = current.parentElement) {
    const style = getComputedStyle(current);
    const canScroll = (overflow: string, size: number, client: number, position: number, step: number) =>
      /auto|scroll/.test(overflow) && size > client && (step < 0 ? position > 0 : position + client < size);
    if (
      (delta.y !== 0 &&
        canScroll(style.overflowY, current.scrollHeight, current.clientHeight, current.scrollTop, delta.y)) ||
      (delta.x !== 0 &&
        canScroll(style.overflowX, current.scrollWidth, current.clientWidth, current.scrollLeft, delta.x))
    ) {
      return current;
    }
  }

  return undefined;
}

/** The topmost element at `point` that belongs to `stage`, ignoring the page around it. */
function hitTest(stage: HTMLElement, point: Point) {
  return document.elementsFromPoint(point.x, point.y).find((element) => stage.contains(element));
}

/** Synthetic pointers' captures by pointer id. */
const captures = new Map<number, { element: Element }>();

/** Pointer ids synthetic pointers use; real pointers never reach them in practice. */
export const syntheticPointerIds = { first: 9000, last: 9999 };

const isSynthetic = (pointerId: number) =>
  pointerId >= syntheticPointerIds.first && pointerId <= syntheticPointerIds.last;

let emulating = false;

/**
 * Wraps `Element.prototype`'s pointer capture methods once, for synthetic pointer ids only; real pointers keep the
 * browser's behaviour.
 */
function emulatePointerCapture() {
  if (emulating) {
    return;
  }

  emulating = true;
  const proto = Element.prototype;
  const set = proto.setPointerCapture;
  const release = proto.releasePointerCapture;
  const has = proto.hasPointerCapture;
  proto.setPointerCapture = function (this: Element, pointerId: number) {
    if (!isSynthetic(pointerId)) {
      return set.call(this, pointerId);
    }

    captures.set(pointerId, { element: this });
  };
  proto.releasePointerCapture = function (this: Element, pointerId: number) {
    if (!isSynthetic(pointerId)) {
      return release.call(this, pointerId);
    }

    if (captures.get(pointerId)?.element === this) {
      captures.delete(pointerId);
    }
  };
  proto.hasPointerCapture = function (this: Element, pointerId: number) {
    if (!isSynthetic(pointerId)) {
      return has.call(this, pointerId);
    }

    return captures.get(pointerId)?.element === this;
  };
}

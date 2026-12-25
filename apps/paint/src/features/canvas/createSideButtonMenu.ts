import { createEventListener } from '@solid-primitives/event-listener';
import { strokeValueAt, type StrokeValue } from '../../shared/ui/strokeValues';

/**
 * Calls a menu to the pointer with the right mouse button or a pen's side button, on the drawing surface or on the open
 * menu itself. The press that calls it can go on as a drag: `point` follows it over the menu, and a release over an item
 * chooses it, so a practised hand does it in one stroke; a release where it was pressed leaves the menu open for
 * ordinary presses. A second press of the button puts the menu away, or takes a step back in it, as `toggle` decides.
 *
 * The same stroke can slide a value (`offerStrokeValue`): moved along it, not just across it on the way to something
 * else, it takes the value from where it is, and letting go keeps it and puts the menu away. A stroke that then leaves
 * the value far to the side gives it back and may choose something else.
 *
 * Android Chrome reports a hovering pen's side buttons only as a change of `buttons` on `pointermove`, without
 * `pointerdown`, so a hovering pen whose `buttons` become nonzero counts as a press and their return to 0 as its release.
 * The browser's own context menu never opens there. Must be created under a Solid owner, which removes the listeners.
 */
export function createSideButtonMenu(options: {
  /** The drawing surface with the overlays on it, read on each event. */
  surface: () => Element | undefined;
  /** The open menu's element, or `undefined` while it is closed. */
  menu: () => Element | null | undefined;
  /** Opens the menu at a point in client CSS pixels, or takes the press on the open one. */
  toggle: (at: MenuPoint) => void;
}) {
  /** Where a pen or a mouse last was over the drawing. A finger that pans is no place to work at. */
  let last: MenuPoint | undefined;
  /** The press that opened the menu, until its release. */
  let held:
    | {
        id: PointerKey;
        origin: MenuPoint;
        hovering: boolean;
        moved: boolean;
        /** The value the stroke is over and where its movement along it is counted from, or has taken since `from`. */
        value?: { element: Element; offered: StrokeValue; from: MenuPoint; taken: boolean };
      }
    | undefined;
  /** Pens touching the screen, whose `buttons` are their contact, not a side button. */
  const contacts = new Set<PointerKey>();
  /** Hovering pens holding a side button, so that one press counts once. */
  const pressed = new Set<PointerKey>();

  createEventListener(
    window,
    'pointerdown',
    (event) => {
      if (event.button !== 2) {
        letGo();

        if (event.pointerType === 'pen') {
          contacts.add(keyOf(event));
        }

        remember(event);
        return;
      }

      if (held?.id === keyOf(event)) {
        // The hovering pen that holds the button touched down: its release now is the pen's lift.
        consume(event);
        held.hovering = false;
        return;
      }

      if (takes(event)) {
        press(event, false);
      }
    },
    { capture: true }
  );

  createEventListener(
    window,
    'pointermove',
    (event) => {
      remember(event);

      if (held?.id === keyOf(event)) {
        consume(event);
        follow(event);
        return;
      }

      if (event.pointerType !== 'pen' || contacts.has(keyOf(event)) || event.pressure > 0) {
        return;
      }

      if (event.buttons === 0) {
        pressed.delete(keyOf(event));
      } else if (!pressed.has(keyOf(event))) {
        pressed.add(keyOf(event));

        if (takes(event)) {
          press(event, true);
        }
      }
    },
    { capture: true }
  );

  createEventListener(
    window,
    'pointerup',
    (event) => {
      contacts.delete(keyOf(event));

      if (held?.id === keyOf(event)) {
        consume(event);
        release(event);
      }
    },
    { capture: true }
  );

  createEventListener(
    window,
    'pointercancel',
    (event) => {
      contacts.delete(keyOf(event));

      if (held?.id === keyOf(event)) {
        letGo();
      }
    },
    { capture: true }
  );

  createEventListener(
    window,
    'contextmenu',
    (event) => {
      if (takes(event)) {
        event.preventDefault();
      }
    },
    { capture: true }
  );

  return {
    /** Opens the menu where the pen or the mouse last was over the drawing, or closes it, as a key or a button asks. */
    toggle: () => options.toggle(last ?? middle())
  };

  function press(event: PointerEvent, hovering: boolean) {
    consume(event);
    const opens = !options.menu();
    held = opens ? { id: keyOf(event), origin: pointOf(event), hovering, moved: false } : undefined;
    options.toggle(pointOf(event));
  }

  function follow(event: PointerEvent) {
    const { origin, hovering } = held!;
    held!.moved ||= Math.hypot(event.clientX - origin.x, event.clientY - origin.y) >= dragDistance;

    if (hovering && event.buttons === 0) {
      pressed.delete(keyOf(event));
      release(event);
    } else if (held!.moved) {
      slide(event);
      mark(held!.value?.element ?? itemAt(event));
    }
  }

  function release(event: PointerEvent) {
    const { moved, value } = held!;
    held = undefined;
    mark(undefined);

    if (value?.taken) {
      value.offered.end();
      options.toggle(pointOf(event));
    } else if (moved) {
      itemAt(event)?.click();
    }
  }

  /** Forgets the press, giving back a value it took. */
  function letGo() {
    const value = held?.value;
    held = undefined;
    mark(undefined);
    if (value?.taken) {
      value.offered.cancel();
    }
  }

  /** Follows the stroke over the menu's values: takes the one it moves along and slides it, or gives it back. */
  function slide(event: PointerEvent) {
    const at = pointOf(event);
    const value = held!.value;

    if (value?.taken) {
      const { left, right, top, bottom } = value.element.getBoundingClientRect();
      const aside = value.offered.vertical()
        ? Math.max(left - at.x, at.x - right)
        : Math.max(top - at.y, at.y - bottom);
      if (options.menu()?.contains(value.element) && aside < giveBackDistance) {
        value.offered.move({ x: at.x - value.from.x, y: at.y - value.from.y });
        return;
      }

      value.offered.cancel();
      held!.value = undefined;
    }

    const under = strokeValueAt(document.elementFromPoint(at.x, at.y));
    if (!under || !options.menu()?.contains(under.element)) {
      held!.value = undefined;
      return;
    }

    // Crossing a value on the way to another part also moves a little along it: a step across starts the count anew.
    const from = value?.element === under.element ? value.from : at;
    const moved = { x: Math.abs(at.x - from.x), y: Math.abs(at.y - from.y) };
    const [along, aside] = under.value.vertical() ? [moved.y, moved.x] : [moved.x, moved.y];
    const across = aside > acrossDistance;
    const taken = !across && along >= alongDistance && under.value.begin();
    held!.value = { element: under.element, offered: under.value, from: across || taken ? at : from, taken };
  }

  /** The menu's enabled button under the pointer. */
  function itemAt(event: PointerEvent) {
    const item = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('button:not(:disabled)');
    return item && options.menu()?.contains(item) ? item : undefined;
  }

  /** Shows `item` as the one a release would choose: a held button gives it no hover of its own. */
  function mark(item: Element | undefined) {
    options.menu()?.querySelectorAll('[data-pointed]').forEach((shown) => {
      if (shown !== item) {
        shown.removeAttribute('data-pointed');
      }
    });
    item?.setAttribute('data-pointed', '');
  }

  /** Whether the button belongs to the menu at `event`: over the drawing, but not in a text field or a dialog there. */
  function takes(event: Event) {
    const { target } = event;
    return (
      target instanceof Element &&
      ((!!options.surface()?.contains(target) && !target.closest('input, textarea, select, dialog')) ||
        !!options.menu()?.contains(target))
    );
  }

  function remember(event: PointerEvent) {
    if (event.pointerType !== 'touch' && event.target instanceof Node && options.surface()?.contains(event.target)) {
      last = pointOf(event);
    }
  }

  function middle(): MenuPoint {
    const rect = options.surface()?.getBoundingClientRect() ?? new DOMRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }
}

/** A point in client CSS pixels. */
type MenuPoint = { x: number; y: number };

/** How far the press moves, in CSS pixels, before its release chooses an item; a pen shakes as its button is pressed. */
const dragDistance = 12;

/** How far along a value the stroke moves, in CSS pixels, before it takes it, and how far across that starts anew. */
const alongDistance = 14;
const acrossDistance = 6;

/** How far beside a value it took the stroke goes, in CSS pixels, before it gives it back. */
const giveBackDistance = 64;

/**
 * What tells one pointer from another here. All pens are one: the Android shell replays a hover Chromium lost under an
 * id of its own, in the middle of a press.
 */
type PointerKey = number | 'pen';

const keyOf = (event: PointerEvent): PointerKey => (event.pointerType === 'pen' ? 'pen' : event.pointerId);

const pointOf = (event: PointerEvent): MenuPoint => ({ x: event.clientX, y: event.clientY });

function consume(event: Event) {
  event.preventDefault();
  event.stopImmediatePropagation();
}

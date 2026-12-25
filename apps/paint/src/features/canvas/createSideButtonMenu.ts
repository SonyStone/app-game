import { createEventListener } from '@solid-primitives/event-listener';

/**
 * Calls a menu to the pointer with the right mouse button or a pen's side button, on the drawing surface or on the open
 * menu itself. The press that calls it can go on as a drag: `point` follows it over the menu, and a release over an item
 * chooses it, so a practised hand does it in one stroke; a release where it was pressed leaves the menu open for
 * ordinary presses. A second press of the button puts the menu away, or takes a step back in it, as `toggle` decides.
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
  let held: { id: PointerKey; origin: MenuPoint; hovering: boolean; moved: boolean } | undefined;
  /** Pens touching the screen, whose `buttons` are their contact, not a side button. */
  const contacts = new Set<PointerKey>();
  /** Hovering pens holding a side button, so that one press counts once. */
  const pressed = new Set<PointerKey>();

  createEventListener(
    window,
    'pointerdown',
    (event) => {
      if (event.button !== 2) {
        held = undefined;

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
        held = undefined;
        mark(undefined);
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
    } else {
      mark(held!.moved ? itemAt(event) : undefined);
    }
  }

  function release(event: PointerEvent) {
    const item = held!.moved ? itemAt(event) : undefined;
    held = undefined;
    mark(undefined);
    item?.click();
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

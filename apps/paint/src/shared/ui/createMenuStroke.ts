import { strokeValueAt, type StrokeValue } from './strokeValues';

/**
 * What a stroke does over a menu that the same stroke opened, as over the menus of a desktop: the item under it is
 * marked, and letting go chooses it. Over an area that takes a point, such as a color wheel (`data-stroke-area`),
 * letting go presses it there.
 *
 * The stroke can also slide a value (`offerStrokeValue`): moved along it, not just across it on the way to something
 * else, it takes the value from where it is, and letting go keeps it. A stroke that then goes far beside the value gives
 * it back and may choose something else.
 *
 * The caller owns the pointer: it follows it, and says when the stroke ends. Holds no reactive state.
 */
export function createMenuStroke(
  /** Whether an element belongs to the menu, read on each move. */
  within: (element: Element) => boolean,
  /** Presses the chosen item; its click by default. */
  choose: (item: HTMLElement) => void = (item) => item.click()
) {
  /** The value the stroke is over, and where its movement along it is counted from, or has taken it since. */
  let value: { element: Element; offered: StrokeValue; from: MenuPoint; taken: boolean } | undefined;
  let marked: Element | undefined;

  return {
    /** Follows the stroke to `at`. */
    follow(at: MenuPoint) {
      slide(at);
      const area = under(at)?.closest('[data-stroke-area]');
      mark(value?.element ?? itemAt(at) ?? (area && within(area) ? area : undefined));
    },
    /**
     * Ends the stroke of `pointerId` at `at`: keeps the value it slides, or chooses what is under it. Returns which it
     * did. Call from the pointer's own release, with the listeners that follow it gone.
     */
    release(at: MenuPoint, pointerId: number): 'value' | 'item' | undefined {
      if (value?.taken) {
        // A hovering pen may tell the last of its way only as the button is let go.
        slide(at);
      }

      const ended = value;
      value = undefined;
      mark(undefined);

      if (ended?.taken) {
        ended.offered.end();
        return 'value';
      }

      const item = itemAt(at);
      if (item) {
        choose(item);
        return 'item';
      }

      const target = under(at);
      if (target?.closest('[data-stroke-area]') && within(target)) {
        tap(target, at, pointerId);
        return 'item';
      }

      return undefined;
    },
    /** Forgets the stroke, giving back a value it took. */
    cancel() {
      const ended = value;
      value = undefined;
      mark(undefined);
      if (ended?.taken) {
        ended.offered.cancel();
      }
    }
  };

  /** Follows the stroke over the values: takes the one it moves along and slides it, or gives it back. */
  function slide(at: MenuPoint) {
    if (value?.taken) {
      const { left, right, top, bottom } = value.element.getBoundingClientRect();
      const aside = value.offered.vertical()
        ? Math.max(left - at.x, at.x - right)
        : Math.max(top - at.y, at.y - bottom);
      if (within(value.element) && aside < giveBackDistance) {
        value.offered.move({ x: at.x - value.from.x, y: at.y - value.from.y });
        return;
      }

      value.offered.cancel();
      value = undefined;
    }

    const found = strokeValueAt(under(at));
    if (!found || !within(found.element)) {
      value = undefined;
      return;
    }

    // Crossing a value on the way to another part also moves a little along it: a step across starts the count anew.
    const from = value?.element === found.element ? value.from : at;
    const vertical = found.value.vertical();
    const moved = { x: at.x - from.x, y: at.y - from.y };
    const across = Math.abs(vertical ? moved.x : moved.y) > acrossDistance;
    const along = vertical ? moved.y : moved.x;
    const taken = !across && Math.abs(along) >= alongDistance && found.value.begin();
    value = { element: found.element, offered: found.value, from: across ? at : from, taken };

    if (taken) {
      // Counted from where the value was taken, however far the stroke came between two of the pointer's events.
      const step = Math.sign(along) * alongDistance;
      value.from = vertical ? { x: from.x, y: from.y + step } : { x: from.x + step, y: from.y };
      slide(at);
    }
  }

  /** The menu's enabled button at a point. */
  function itemAt(at: MenuPoint) {
    const item = under(at)?.closest<HTMLElement>('button:not(:disabled)');
    return item && within(item) ? item : undefined;
  }

  /** Shows `item` as the one a release would choose: a held button gives it no hover of its own. */
  function mark(item: Element | undefined) {
    if (item !== marked) {
      marked?.removeAttribute('data-pointed');
      item?.setAttribute('data-pointed', '');
      marked = item;
    }
  }
}

/** A point in client CSS pixels. */
export type MenuPoint = { x: number; y: number };

function under({ x, y }: MenuPoint) {
  return document.elementFromPoint(x, y);
}

/** Presses `target` at a point and lifts, with a pointer the browser knows, since a press may capture it. */
function tap(target: Element, { x, y }: MenuPoint, pointerId: number) {
  for (const [type, buttons] of [['pointerdown', 1], ['pointerup', 0]] as const) {
    target.dispatchEvent(
      new PointerEvent(type, {
        clientX: x,
        clientY: y,
        button: 0,
        buttons,
        pointerId,
        pointerType: 'mouse',
        isPrimary: true,
        bubbles: true,
        cancelable: true,
        composed: true
      })
    );
  }
}

/** How far along a value the stroke moves, in CSS pixels, before it takes it, and how far across that starts anew. */
const alongDistance = 14;
const acrossDistance = 6;

/** How far beside a value it took the stroke goes, in CSS pixels, before it gives it back. */
const giveBackDistance = 64;

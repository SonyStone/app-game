import { createSignal, onCleanup } from 'solid-js';

/**
 * Headless press-slide-release state machine. Create under a Solid owner.
 * The caller supplies hit testing, rendering, focus and dismissal bindings.
 * Hover opens after 180 ms and closes 300 ms after leaving; press-opened menus stay.
 * Only the initiating pointer can move, release or cancel a press. Release without
 * an item keeps the menu open, matching Paint Flyout, including release outside.
 */
export function createPressMenu<T>(options: {
  /** Called once after a committed choice; never for previews or cancellation. */
  onPick: (item: T) => void;
}) {
  type Snapshot = { origin: 'hover' | 'press' | 'keyboard' | undefined; highlighted: T | undefined };
  let current: Snapshot = { origin: undefined, highlighted: undefined };
  const [state, setState] = createSignal(current);
  let pointer: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const publish = (next: Snapshot) => {
    current = next;
    setState(next);
  };
  const stopTimer = () => clearTimeout(timer);
  const close = () => {
    stopTimer();
    pointer = undefined;
    publish({ origin: undefined, highlighted: undefined });
  };
  const pick = (item: T) => {
    if (!current.origin) {
      return;
    }

    close();
    options.onPick(item);
  };
  onCleanup(() => {
    stopTimer();
    pointer = undefined;
  });

  return {
    /** Reactive snapshot; undefined origin means closed. */
    state,
    close,
    pick,
    /** Pressing a latched menu's trigger again closes it. Hover-opened becomes pressed. */
    press(id: number) {
      if (pointer !== undefined) {
        return;
      }

      stopTimer();
      if (current.origin === 'press' || current.origin === 'keyboard') {
        close();
        return;
      }

      pointer = id;
      publish({ origin: 'press', highlighted: undefined });
    },
    /** Preview the enabled item under the active pointer, or clear it over empty space. */
    move(id: number, item: T | undefined) {
      if (pointer === id) {
        publish({ ...current, highlighted: item });
      }
    },
    /** Commit the release hit; an empty hit leaves the menu latched for a tap. */
    release(id: number, item: T | undefined) {
      if (pointer !== id) {
        return;
      }

      pointer = undefined;
      if (item !== undefined) {
        pick(item);
      } else {
        publish({ ...current, highlighted: undefined });
      }
    },
    /** Cancellation ends tracking and clears the preview without choosing. */
    cancel(id: number) {
      if (pointer === id) {
        close();
      }
    },
    /** Call only for an unpressed mouse or hovering pen, on trigger and menu enter. */
    enter() {
      stopTimer();
      if (!current.origin) {
        timer = setTimeout(() => publish({ origin: 'hover', highlighted: undefined }), 180);
      }
    },
    /** Cancel pending hover intent or schedule dismissal of a hover-opened menu. */
    leave() {
      stopTimer();
      if (current.origin === 'hover') {
        timer = setTimeout(close, 300);
      }
    },
    /** Enter/Space activation. Focus management belongs to the rendering adapter. */
    toggleKeyboard() {
      stopTimer();
      if (current.origin) {
        close();
      } else {
        publish({ origin: 'keyboard', highlighted: undefined });
      }
    }
  };
}

/** Stage-local placement with a 6 px gap and 8 px safe margin. Menu size must fit the stage. */
export function placePressMenu(
  anchor: { left: number; top: number; width: number; height: number },
  menu: { width: number; height: number },
  stage: { width: number; height: number }
) {
  const above = anchor.top + anchor.height + 6 + menu.height > stage.height - 8;
  return {
    above,
    left: Math.max(8, Math.min(stage.width - menu.width - 8, anchor.left + anchor.width / 2 - menu.width / 2)),
    top: Math.max(8, above ? anchor.top - 6 - menu.height : anchor.top + anchor.height + 6)
  };
}

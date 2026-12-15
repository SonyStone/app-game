import { createEventListener } from '@solid-primitives/event-listener';
import { createSignal, onCleanup, type Accessor } from 'solid-js';

/**
 * Ordered stops with fractional interpolation. Create under a Solid owner; bind `strip` to the scrolling row and
 * `thumbnail(index)` to each button. Touch retains native scrolling. The caller owns saving and timed visits.
 */
export function createViewStrip<T>(options: {
  stops: Accessor<readonly T[]>;
  interpolate: (from: T, to: T, fraction: number) => T;
  onScrub: (value: T, position: number) => void;
  onVisit: (value: T, index: number) => void;
}) {
  const [element, setElement] = createSignal<HTMLElement>();
  const [position, setPosition] = createSignal(0);
  const [scrubbing, setScrubbing] = createSignal(false);
  let press: { id: number; x: number } | undefined;
  let dragged = false;
  let disposed = false;
  let node: HTMLElement | undefined;

  function scrub(value: number) {
    const stops = options.stops();
    if (!stops.length) {
      return;
    }

    const at = Math.max(0, Math.min(stops.length - 1, value));
    const index = Math.floor(at);
    setPosition(at);
    options.onScrub(options.interpolate(stops[index]!, stops[Math.min(index + 1, stops.length - 1)]!, at - index), at);
  }

  function visit(index: number) {
    const stop = options.stops()[index];
    if (stop === undefined) {
      return;
    }

    setPosition(index);
    options.onVisit(stop, index);
  }

  function finish(event: PointerEvent) {
    if (press?.id !== event.pointerId) {
      return;
    }

    const id = press.id;
    press = undefined;
    setScrubbing(false);
    if (node?.hasPointerCapture(id)) {
      node.releasePointerCapture(id);
    }
  }

  createEventListener(
    () => window,
    'pointermove',
    (event) => {
      if (press?.id !== event.pointerId || !node) {
        return;
      }

      if (!dragged && Math.abs(event.clientX - press.x) > 4) {
        dragged = true;
        setScrubbing(true);
        node.setPointerCapture(event.pointerId);
      }

      if (dragged) {
        const buttons = [...node.querySelectorAll<HTMLElement>('[data-view-stop]')];
        const at = positionAt(
          event.clientX,
          buttons.map((button) => {
            const rect = button.getBoundingClientRect();
            return rect.left + rect.width / 2;
          })
        );
        scrub(at);
        buttons[Math.round(at)]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
  );
  createEventListener(() => window, ['pointerup', 'pointercancel'], finish);
  createEventListener(
    element,
    'wheel',
    (event) => {
      const row = event.currentTarget as HTMLElement;
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && row.scrollWidth > row.clientWidth) {
        event.preventDefault();
        row.scrollBy({
          left: wheelDistance(event.deltaY, getComputedStyle(row).direction, event.deltaMode, row.clientWidth)
        });
      }
    },
    { passive: false }
  );
  onCleanup(() => {
    disposed = true;
    const id = press?.id;
    press = undefined;
    if (id !== undefined && node?.hasPointerCapture(id)) {
      node.releasePointerCapture(id);
    }
  });

  return {
    position,
    scrubbing,
    scrub,
    visit,
    strip: {
      ref: (value: HTMLElement) => {
        node = value;
        setElement(value);
      },
      onPointerDown(event: PointerEvent) {
        if (!press && event.button === 0) {
          dragged = false;
          if (event.pointerType !== 'touch') {
            press = { id: event.pointerId, x: event.clientX };
          }
        }
      },
      onLostPointerCapture(event: PointerEvent) {
        if (!disposed) {
          finish(event);
        }
      }
    },
    /** Native buttons provide Tab, Enter and Space; suppress only the pointer click following a scrub. */
    thumbnail(index: number) {
      return {
        'data-view-stop': '',
        onClick(event: MouseEvent) {
          if (!dragged || event.detail === 0) {
            visit(index);
          }
        }
      };
    }
  };
}

/** Fractional list index at `x`; centers must be strictly monotonic, in either reading direction. */
export function positionAt(x: number, centers: readonly number[]) {
  for (let index = 0; index + 1 < centers.length; index++) {
    const fraction = (x - centers[index]!) / (centers[index + 1]! - centers[index]!);
    if (fraction <= 1 || index + 2 === centers.length) {
      return index + Math.min(Math.max(fraction, 0), 1);
    }
  }

  return 0;
}

/** Converts vertical wheel units into horizontal CSS pixels following the row's reading direction. */
export function wheelDistance(delta: number, direction: string, mode = 0, pageWidth = 1) {
  return delta * (mode === 1 ? 16 : mode === 2 ? pageWidth : 1) * (direction === 'rtl' ? -1 : 1);
}

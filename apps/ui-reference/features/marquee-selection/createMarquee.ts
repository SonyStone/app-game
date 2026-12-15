import { createEventListener } from '@solid-primitives/event-listener';
import { createSignal, onCleanup } from 'solid-js';

/** A rectangle in scroll-content coordinates, with nonnegative dimensions. */
export type MarqueeRect = { x: number; y: number; width: number; height: number };
/** A point in scroll-content coordinates. */
export type MarqueePoint = { x: number; y: number };
/** Shift adds; Ctrl/Cmd toggles against the selection at press time. Toggle takes precedence. */
export type MarqueeModifiers = { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean };

/**
 * Mouse/pen box selection with a 4 px threshold, edge scrolling and Escape rollback.
 * Call under a Solid owner. Render `rect()` inside the positioned scroll content and
 * attach `onPointerDown` to the viewport. Touch is left to native scrolling.
 * Hit tests receive content coordinates and must query the model, not just mounted rows.
 */
export function createMarquee<Id>(options: {
  /** Scrolling viewport; listeners follow replacement of this element. */
  element: () => HTMLElement | undefined;
  /** Authoritative selection, snapshotted once per accepted press. */
  selection: () => ReadonlySet<Id>;
  /** Receives a fresh set on each move or rollback. */
  onSelection: (ids: Set<Id>) => void;
  /** Return ids hit by this rectangle, using list ranges or spatial bounds. */
  hitTest: (rect: MarqueeRect) => Iterable<Id>;
  /** Reject item drags and controls; ground or empty gutters may return true. */
  canStart: (event: PointerEvent) => boolean;
}) {
  const [rect, setRect] = createSignal<MarqueeRect | null>(null);
  let gesture:
    | {
        id: number;
        element: HTMLElement;
        origin: MarqueePoint;
        client: MarqueePoint;
        initial: Set<Id>;
        modifiers: MarqueeModifiers;
        phase: 'pressed' | 'drawing' | 'canceled';
      }
    | undefined;
  let frame = 0;
  let previousTime = 0;
  let suppressClick = false;
  let clickTimer: ReturnType<typeof setTimeout> | undefined;

  const release = () => {
    const old = gesture;
    gesture = undefined;
    cancelAnimationFrame(frame);
    frame = 0;
    previousTime = 0;
    if (old?.element.hasPointerCapture(old.id)) {
      old.element.releasePointerCapture(old.id);
    }
  };
  const update = () => {
    if (gesture?.phase !== 'drawing') {
      return;
    }

    const next = normalizeMarquee(gesture.origin, contentPoint(gesture.element, gesture.client));
    setRect(next);
    options.onSelection(combineMarqueeSelection(gesture.initial, options.hitTest(next), gesture.modifiers));
  };
  const tick = (time: number) => {
    if (gesture?.phase !== 'drawing') {
      return;
    }

    const elapsed = previousTime ? Math.min(100, time - previousTime) : 1000 / 60;
    previousTime = time;
    const bounds = gesture.element.getBoundingClientRect();
    gesture.element.scrollTop += (marqueeScrollSpeed(gesture.client.y, bounds.top, bounds.bottom) * elapsed) / 1000;
    update();
    frame = requestAnimationFrame(tick);
  };
  const cancel = () => {
    if (!gesture || gesture.phase === 'canceled') {
      return;
    }

    options.onSelection(new Set(gesture.initial));
    gesture.phase = 'canceled';
    cancelAnimationFrame(frame);
    setRect(null);
  };
  const guardClick = () => {
    suppressClick = true;
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => {
      suppressClick = false;
    }, 0);
  };

  createEventListener(
    window,
    'pointermove',
    (event) => {
      if (!gesture || gesture.id !== event.pointerId || gesture.phase === 'canceled') {
        return;
      }

      gesture.client = { x: event.clientX, y: event.clientY };
      const point = contentPoint(gesture.element, gesture.client);
      if (gesture.phase === 'pressed') {
        if (Math.hypot(point.x - gesture.origin.x, point.y - gesture.origin.y) < 4) {
          return;
        }

        gesture.phase = 'drawing';
        if (event.isTrusted) {
          gesture.element.setPointerCapture(event.pointerId);
        }
        frame = requestAnimationFrame(tick);
      }
      event.preventDefault();
      update();
    },
    { passive: false }
  );
  createEventListener(window, 'pointerup', (event) => {
    if (!gesture || gesture.id !== event.pointerId) {
      return;
    }

    gesture.client = { x: event.clientX, y: event.clientY };
    update();
    if (gesture.phase !== 'pressed') {
      guardClick();
    } else if (!gesture.modifiers.shiftKey && !gesture.modifiers.ctrlKey && !gesture.modifiers.metaKey) {
      options.onSelection(new Set());
    }
    release();
    setRect(null);
  });
  createEventListener(window, 'pointercancel', (event) => {
    if (gesture?.id === event.pointerId) {
      cancel();
      release();
    }
  });
  createEventListener(options.element, 'lostpointercapture', (event) => {
    if (gesture?.id === event.pointerId) {
      cancel();
      release();
    }
  });
  createEventListener(options.element, 'scroll', update);
  createEventListener(window, 'keydown', (event) => {
    if (event.key === 'Escape' && gesture) {
      event.preventDefault();
      cancel();
    }
  });
  createEventListener(window, 'blur', () => {
    cancel();
    release();
  });
  createEventListener(
    options.element,
    'click',
    (event) => {
      if (suppressClick && event.detail !== 0) {
        event.preventDefault();
        event.stopImmediatePropagation();
        suppressClick = false;
      }
    },
    { capture: true }
  );
  createEventListener(options.element, ['dragstart', 'selectstart'], (event) => {
    if (gesture) {
      event.preventDefault();
    }
  });
  onCleanup(() => {
    // Disposal releases resources without writing signals or invoking consumer state setters.
    release();
    clearTimeout(clickTimer);
  });

  return {
    rect,
    /** Attach to the scroll viewport; accepted presses preserve native touch scrolling. */
    onPointerDown(event: PointerEvent) {
      const element = options.element();
      if (gesture || !element || event.button !== 0 || event.pointerType === 'touch' || !options.canStart(event)) {
        return;
      }

      event.preventDefault();
      element.focus({ preventScroll: true });
      const client = { x: event.clientX, y: event.clientY };
      gesture = {
        id: event.pointerId,
        element,
        client,
        origin: contentPoint(element, client),
        initial: new Set(options.selection()),
        modifiers: { shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey },
        phase: 'pressed'
      };
    }
  };
}

/** Normalizes drags in all four directions. */
export function normalizeMarquee(start: MarqueePoint, end: MarqueePoint): MarqueeRect {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y)
  };
}

/** Inclusive spatial test: touching edges count; contain requires all four sides inside. */
export function marqueeHits(box: MarqueeRect, item: MarqueeRect, mode: 'intersect' | 'contain' = 'intersect') {
  if (mode === 'contain') {
    return (
      item.x >= box.x &&
      item.y >= box.y &&
      item.x + item.width <= box.x + box.width &&
      item.y + item.height <= box.y + box.height
    );
  }

  return (
    item.x + item.width >= box.x &&
    item.x <= box.x + box.width &&
    item.y + item.height >= box.y &&
    item.y <= box.y + box.height
  );
}

/** Recompute from the press snapshot so repeated hits never toggle twice. */
export function combineMarqueeSelection<Id>(
  initial: ReadonlySet<Id>,
  hits: Iterable<Id>,
  modifiers: MarqueeModifiers
): Set<Id> {
  const unique = new Set(hits);
  if (modifiers.ctrlKey || modifiers.metaKey) {
    const next = new Set(initial);
    for (const id of unique) {
      if (initial.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
    }
    return next;
  }

  return modifiers.shiftKey ? new Set([...initial, ...unique]) : unique;
}

/** Edge band is 24 px; speed grows linearly and caps at 1600 px/second. */
export function marqueeScrollSpeed(y: number, top: number, bottom: number) {
  if (y < top + 24) {
    return -Math.min(1600, (top + 24 - y) * 20);
  }
  if (y > bottom - 24) {
    return Math.min(1600, (y - bottom + 24) * 20);
  }
  return 0;
}

function contentPoint(element: HTMLElement, client: MarqueePoint): MarqueePoint {
  const bounds = element.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(element.scrollWidth, client.x - bounds.left - element.clientLeft + element.scrollLeft)),
    y: Math.max(0, Math.min(element.scrollHeight, client.y - bounds.top - element.clientTop + element.scrollTop))
  };
}

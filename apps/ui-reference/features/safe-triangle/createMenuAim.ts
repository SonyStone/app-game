import { createSignal, onCleanup } from 'solid-js';

/**
 * Guards an open submenu while a hovering pointer travels through its near-edge triangle.
 * Create under a Solid owner. All geometry uses the same coordinates, usually viewport pixels.
 * Call `move` only for hover input; taps and keys call `activate` directly. `cancel` clears the
 * guard but keeps the submenu open. Owner disposal cancels the timer without reactive writes.
 */
export function createMenuAim<Key extends string>(options: {
  /** Resolve the row under a point, including when the stall timer expires. */
  itemAt: (point: AimPoint) => Key | undefined;
  /** Current submenu bounds for a key; undefined when no panel is mounted. */
  submenuRect: (key: Key) => AimRect | undefined;
  /** Rest time before a sibling takes over, in milliseconds. Defaults to 400. */
  stallMs?: number;
}) {
  type Triangle = { apex: AimPoint; top: AimPoint; bottom: AimPoint; aiming: boolean };
  let active: Key | undefined;
  let triangle: Triangle | undefined;
  let previous: AimPoint | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const [state, setState] = createSignal<{ active: Key | undefined; triangle: Triangle | undefined }>({
    active,
    triangle
  });
  const publish = () => setState({ active, triangle });
  const clearTimer = () => clearTimeout(timer);

  onCleanup(() => {
    disposed = true;
    clearTimer();
  });

  return { active: () => state().active, triangle: () => state().triangle, move, activate, cancel };

  function move(point: AimPoint) {
    if (disposed) {
      return;
    }

    const from = previous;
    previous = point;
    const rect = active === undefined ? undefined : options.submenuRect(active);
    const hovered = options.itemAt(point);
    clearTimer();

    if (rect && containsPoint(rect, point)) {
      triangle = undefined;
      publish();
      return;
    }

    const base = rect && { top: { x: rect.left, y: rect.top }, bottom: { x: rect.left, y: rect.bottom } };
    const apex = triangle?.aiming ? triangle.apex : from;
    if (base && apex && (triangle?.aiming || hovered !== active) && inTriangle(point, apex, base.top, base.bottom)) {
      triangle = { apex, ...base, aiming: true };
      timer = setTimeout(() => {
        triangle = undefined;
        active = options.itemAt(point) ?? active;
        publish();
      }, options.stallMs ?? 400);
      publish();
      return;
    }

    active = hovered ?? active;
    const opened = active === undefined ? undefined : options.submenuRect(active);
    triangle =
      opened && hovered
        ? {
            apex: point,
            top: { x: opened.left, y: opened.top },
            bottom: { x: opened.left, y: opened.bottom },
            aiming: false
          }
        : undefined;
    publish();
  }

  /** Open immediately, bypassing pointer intent; undefined closes. */
  function activate(key: Key | undefined) {
    if (disposed) {
      return;
    }

    clearTimer();
    previous = undefined;
    triangle = undefined;
    active = key;
    publish();
  }

  /** Forget pointer history and pending takeover, keeping the current item. */
  function cancel() {
    activate(active);
  }
}

/** A point in the caller's coordinate system. */
export type AimPoint = { x: number; y: number };

/** Axis-aligned submenu bounds; the near edge is the left edge in this right-opening implementation. */
export type AimRect = { left: number; right: number; top: number; bottom: number };

/** Inclusive rectangle hit test. */
export function containsPoint(rect: AimRect, point: AimPoint) {
  return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
}

/** Inclusive triangle hit test for either winding; zero-area triangles never guard a menu. */
export function inTriangle(point: AimPoint, a: AimPoint, b: AimPoint, c: AimPoint) {
  const cross = (o: AimPoint, u: AimPoint, v: AimPoint) => (u.x - o.x) * (v.y - o.y) - (u.y - o.y) * (v.x - o.x);
  if (cross(a, b, c) === 0) {
    return false;
  }

  const d1 = cross(a, b, point);
  const d2 = cross(b, c, point);
  const d3 = cross(c, a, point);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

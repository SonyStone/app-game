import { createSignal, onCleanup, type Accessor } from 'solid-js';

/** A viewport-local CSS-pixel point, or an unscaled document point. */
export type Point = { x: number; y: number };
/** Translation in CSS pixels, uniform scale, and rotation in radians about the document origin. */
export type View = Point & { scale: number; rotation: number };
/** Document bounds in world coordinates. */
export type Bounds = Point & { width: number; height: number };

/**
 * Headless navigation under a Solid owner. Coordinates passed to gesture commands must be viewport-local.
 * Starts fitted, follows size changes until manually moved, and clamps scale to 0.05–8 by default.
 * The first two admitted pointer IDs pan, pinch and rotate; adding/removing pointers rebases without moving.
 * Input arbitration, capture and tool cancellation belong to the caller. No inertia or DOM listeners.
 */
export function createViewport(options: {
  size: Accessor<{ width: number; height: number }>;
  bounds: Bounds;
  minScale?: number;
  maxScale?: number;
}) {
  const min = options.minScale ?? 0.05;
  const max = options.maxScale ?? 8;
  if (!(min > 0 && max >= min && Number.isFinite(max))) {
    throw new RangeError('Scale limits must be finite, positive and ordered.');
  }

  const clamp = (scale: number) => Math.min(max, Math.max(min, scale));
  const [manual, setManual] = createSignal<View>();
  const fitted = (): View => {
    const { width, height } = options.size();
    const bounds = options.bounds;
    const scale = clamp(
      Math.min(
        Math.max(1, width - 32) / Math.max(1, bounds.width),
        Math.max(1, height - 32) / Math.max(1, bounds.height)
      )
    );
    return place({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }, center(), scale, 0);
  };
  const view = () => manual() ?? fitted();
  const center = () => ({ x: options.size().width / 2, y: options.size().height / 2 });
  const pointers = new Map<number, Point>();
  let gesture: { anchor: Point; scale: number; rotation: number; distance: number; angle: number } | undefined;

  const rebase = () => {
    const metrics = measure([...pointers.values()]);
    const current = view();
    gesture = metrics && {
      ...metrics,
      anchor: screenToWorld(current, metrics.center),
      scale: current.scale,
      rotation: current.rotation
    };
  };
  const cancel = () => {
    pointers.clear();
    gesture = undefined;
  };
  onCleanup(cancel);

  return {
    view,
    /** CSS transform for a document layer with transform-origin: 0 0. */
    transform: () => {
      const v = view();
      return `translate(${v.x}px, ${v.y}px) rotate(${v.rotation}rad) scale(${v.scale})`;
    },
    /** Returns to unrotated fit mode, following viewport size again. */
    fit() {
      cancel();
      setManual(undefined);
    },
    /** Centers the document at 100% with zero rotation, within configured limits. */
    actualSize() {
      cancel();
      const b = options.bounds;
      setManual(place({ x: b.x + b.width / 2, y: b.y + b.height / 2 }, center(), clamp(1), 0));
    },
    /** Moves the document by CSS pixels, regardless of zoom or rotation. */
    panBy(delta: Point) {
      const current = view();
      setManual({ ...current, x: current.x + delta.x, y: current.y + delta.y });
    },
    /** Keeps the world point beneath anchor fixed, including when zoom reaches a clamp. */
    zoomAt(factor: number, anchor = center()) {
      if (!(factor > 0) || !Number.isFinite(factor)) {
        return;
      }

      const current = view();
      setManual(place(screenToWorld(current, anchor), anchor, clamp(current.scale * factor), current.rotation));
    },
    /** Admits a pointer chosen by the caller; duplicate IDs are ignored. */
    begin(id: number, point: Point) {
      if (pointers.has(id)) {
        return;
      }

      pointers.set(id, point);
      rebase();
    },
    /** Unrelated pointer IDs have no effect. Rotation follows the shortest signed angle. */
    move(id: number, point: Point) {
      if (!pointers.has(id) || !gesture) {
        return;
      }

      pointers.set(id, point);
      const metrics = measure([...pointers.values()]);
      if (!metrics) {
        return;
      }

      const scale = gesture.distance > 0 ? clamp((gesture.scale * metrics.distance) / gesture.distance) : gesture.scale;
      const angle = metrics.angle - gesture.angle;
      const rotation = gesture.rotation + Math.atan2(Math.sin(angle), Math.cos(angle));
      setManual(place(gesture.anchor, metrics.center, scale, rotation));
    },
    /** Ends or cancels one pointer; the remaining finger continues panning without a jump. */
    end(id: number) {
      if (pointers.delete(id)) {
        rebase();
      }
    },
    /** Clears plain gesture state; safe during owner disposal. */
    cancel
  };
}

/** Converts viewport CSS pixels to document coordinates, undoing translation, rotation and scale. */
export function screenToWorld(view: View, point: Point): Point {
  return rotate({ x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale }, -view.rotation);
}

/** Converts document coordinates to viewport CSS pixels. */
export function worldToScreen(view: View, point: Point): Point {
  const rotated = rotate(point, view.rotation);
  return { x: view.x + rotated.x * view.scale, y: view.y + rotated.y * view.scale };
}

function place(world: Point, screen: Point, scale: number, rotation: number): View {
  const offset = rotate(world, rotation);
  return { x: screen.x - offset.x * scale, y: screen.y - offset.y * scale, scale, rotation };
}

function rotate(point: Point, angle: number): Point {
  return {
    x: point.x * Math.cos(angle) - point.y * Math.sin(angle),
    y: point.x * Math.sin(angle) + point.y * Math.cos(angle)
  };
}

function measure(points: Point[]) {
  const [a, b] = points;
  if (!a) {
    return undefined;
  }

  return b
    ? {
        center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        distance: Math.hypot(b.x - a.x, b.y - a.y),
        angle: Math.atan2(b.y - a.y, b.x - a.x)
      }
    : { center: a, distance: 0, angle: 0 };
}

/** Converts wheel units to CSS pixels. Page mode uses the local viewport height. */
export function wheelPixels(delta: number, mode: number, pageHeight: number): number {
  return delta * (mode === 1 ? 33 : mode === 2 ? pageHeight : 1);
}

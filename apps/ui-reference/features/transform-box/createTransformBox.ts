import { createSignal, onCleanup } from 'solid-js';

/** A point in document units. */
export type Point = { x: number; y: number };
/** An oriented rectangle, with its centre in document units and angle in radians. Dimensions must be positive. */
export type TransformBox = Point & { width: number; height: number; angle: number };
/** Resize handles follow compass order; move operates on the box body. */
export type Handle = 'nw' | 'ne' | 'se' | 'sw' | 'n' | 'e' | 's' | 'w' | 'rotate' | 'move';

/**
 * Owns one box and one pointer gesture under a Solid owner. Coordinates are document units; zoom is CSS pixels
 * per unit. Preview always derives from the press snapshot. Only a changed release calls onCommit, once, with
 * before/after snapshots. Escape adapters call cancel; pointercancel does the same. No aspect-ratio lock.
 * Hierarchy, selection, parent matrices and undo storage belong to the caller. select cancels a pending preview.
 */
export function createTransformBox(options: {
  initial: TransformBox;
  onCommit?: (after: TransformBox, before: TransformBox) => void;
}) {
  const [box, setBox] = createSignal(options.initial);
  const [active, setActive] = createSignal<Handle>();
  let current = options.initial;
  let gesture: { pointerId: number; handle: Handle; start: Point; before: TransformBox } | undefined;

  function select(next: TransformBox) {
    gesture = undefined;
    current = next;
    setBox(next);
    setActive(undefined);
  }

  function begin(pointerId: number, handle: Handle, point: Point) {
    if (gesture) {
      return false;
    }

    gesture = { pointerId, handle, start: point, before: current };
    setActive(handle);
    return true;
  }

  function move(pointerId: number, point: Point, shift = false) {
    if (!gesture || gesture.pointerId !== pointerId) {
      return;
    }

    current = transformBox(gesture.before, gesture.handle, gesture.start, point, shift);
    setBox(current);
  }

  function end(pointerId: number) {
    if (!gesture || gesture.pointerId !== pointerId) {
      return;
    }

    const before = gesture.before;
    gesture = undefined;
    setActive(undefined);
    if (Object.keys(before).some((key) => before[key as keyof TransformBox] !== current[key as keyof TransformBox])) {
      options.onCommit?.(current, before);
    }
  }

  function cancel() {
    if (!gesture) {
      return;
    }

    current = gesture.before;
    gesture = undefined;
    setBox(current);
    setActive(undefined);
  }

  onCleanup(() => {
    gesture = undefined;
  });

  return { box, active, select, begin, move, end, cancel };
}

/** Computes preview from a frozen press snapshot; Shift snaps rotation delta or locks the smaller move axis. */
export function transformBox(
  box: TransformBox,
  handle: Handle,
  start: Point,
  point: Point,
  shift = false
): TransformBox {
  if (handle === 'move') {
    let x = point.x - start.x;
    let y = point.y - start.y;
    if (shift) {
      if (Math.abs(x) > Math.abs(y)) {
        y = 0;
      } else {
        x = 0;
      }
    }

    return { ...box, x: box.x + x, y: box.y + y };
  }

  if (handle === 'rotate') {
    const delta = Math.atan2(point.y - box.y, point.x - box.x) - Math.atan2(start.y - box.y, start.x - box.x);
    const wrapped = Math.atan2(Math.sin(delta), Math.cos(delta));
    const step = Math.PI / 12;
    return { ...box, angle: box.angle + (shift ? Math.round(wrapped / step) * step : wrapped) };
  }

  const direction = directions[handle];
  const local = turn({ x: point.x - box.x, y: point.y - box.y }, -box.angle);
  const anchor = { x: (-direction.x * box.width) / 2, y: (-direction.y * box.height) / 2 };
  const ratio = (value: number, anchor: number, size: number, direction: number) =>
    direction === 0 || size < 0.0001 ? 1 : Math.min(50, Math.max(0.02, (value - anchor) / (size * direction)));
  const width = box.width * ratio(local.x, anchor.x, box.width, direction.x);
  const height = box.height * ratio(local.y, anchor.y, box.height, direction.y);
  const offset = turn({ x: anchor.x + (direction.x * width) / 2, y: anchor.y + (direction.y * height) / 2 }, box.angle);
  return { ...box, x: box.x + offset.x, y: box.y + offset.y, width, height };
}

/** Visible handles in hit priority, with constant screen sizes: knob 28 px above, midpoints only on edges ≥24 px. */
export function boxHandles(box: TransformBox, zoom = 1) {
  const handles: { kind: Exclude<Handle, 'move'>; at: Point }[] = [
    { kind: 'rotate', at: { x: 0, y: -box.height / 2 - 28 / zoom } }
  ];
  for (const kind of ['nw', 'ne', 'se', 'sw', 'n', 'e', 's', 'w'] as const) {
    if ((kind === 'n' || kind === 's') && box.width * zoom < 24) {
      continue;
    }
    if ((kind === 'e' || kind === 'w') && box.height * zoom < 24) {
      continue;
    }

    const direction = directions[kind];
    handles.push({ kind, at: { x: (direction.x * box.width) / 2, y: (direction.y * box.height) / 2 } });
  }
  return handles.map(({ kind, at }) => {
    const offset = turn(at, box.angle);
    return { kind, at: { x: box.x + offset.x, y: box.y + offset.y } };
  });
}

/** Tests knob → corners → midpoints → body → empty. Distances shrink in document units as zoom grows. */
export function hitTransformBox(box: TransformBox, point: Point, zoom = 1): Handle | undefined {
  for (const handle of boxHandles(box, zoom)) {
    const radius = handle.kind.length === 1 ? 6 : 8;
    if (Math.hypot(point.x - handle.at.x, point.y - handle.at.y) <= radius / zoom) {
      return handle.kind;
    }
  }
  const local = turn({ x: point.x - box.x, y: point.y - box.y }, -box.angle);
  if (Math.abs(local.x) <= box.width / 2 && Math.abs(local.y) <= box.height / 2) {
    return 'move';
  }
  return undefined;
}

function turn(point: Point, angle: number): Point {
  return {
    x: point.x * Math.cos(angle) - point.y * Math.sin(angle),
    y: point.x * Math.sin(angle) + point.y * Math.cos(angle)
  };
}

const directions = {
  nw: { x: -1, y: -1 },
  ne: { x: 1, y: -1 },
  se: { x: 1, y: 1 },
  sw: { x: -1, y: 1 },
  n: { x: 0, y: -1 },
  e: { x: 1, y: 0 },
  s: { x: 0, y: 1 },
  w: { x: -1, y: 0 }
} as const;

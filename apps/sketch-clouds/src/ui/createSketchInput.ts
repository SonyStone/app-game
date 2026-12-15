import { createEventListener, makeEventListener } from '@solid-primitives/event-listener';
import type { Accessor } from 'solid-js';
import type { FrameHandle } from '../scene/cloud';
import type { CloudStudio, ScreenPoint } from '../scene/createCloudStudio';

/**
 * Pointer, wheel and keyboard controls of the sketch surface. A left drag, pen or one finger draws a
 * stroke that becomes a cloud on release; a tap selects the cloud under it; a drag inside the
 * selected cloud's frame moves it. Right drag (or Alt + drag) orbits, middle or Shift + right drag
 * pans, the wheel zooms; on touch two fingers orbit and pinch to zoom. Delete removes the selected
 * cloud, Escape deselects. `onStroke` receives the stroke in progress, or `undefined` when it ends;
 * `onRelease` receives the outline a finished stroke's cloud fills, once the cloud starts to grow.
 * Listeners follow the `surface` accessor and are removed with the calling owner.
 */
export function createSketchInput(
  surface: Accessor<HTMLElement | undefined>,
  studio: CloudStudio,
  onStroke: (points: ScreenPoint[] | undefined) => void,
  onRelease: (points: ScreenPoint[]) => void
) {
  type Gesture =
    | { kind: 'draw'; pointerId: number; points: ScreenPoint[] }
    | { kind: 'camera'; pointerId: number; mode: 'orbit' | 'pan'; last: ScreenPoint }
    | { kind: 'move'; pointerId: number; start: ScreenPoint; apply: (dx: number, dy: number) => void }
    | { kind: 'pinch'; last: { middle: ScreenPoint; spread: number } };

  const touches = new Map<number, ScreenPoint>();
  let gesture: Gesture | undefined;

  const local = (event: PointerEvent | WheelEvent): ScreenPoint => {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  createEventListener(surface, 'pointerdown', (event) => {
    // Frame handles run their own drag.
    if (event.target instanceof Element && event.target.closest('[data-frame-handle]')) {
      return;
    }

    const point = local(event);
    if (event.pointerType === 'touch') {
      touches.set(event.pointerId, point);
      if (touches.size === 2) {
        // A second finger turns a stroke that just started into a camera gesture.
        if (gesture?.kind === 'draw') {
          onStroke(undefined);
        }

        gesture = { kind: 'pinch', last: pinchOf(touches) };
        return;
      }

      if (touches.size > 2) {
        return;
      }
    }

    if (gesture) {
      return;
    }

    const cameraMode =
      event.button === 1 || (event.button === 2 && event.shiftKey)
        ? 'pan'
        : event.button === 2 || event.altKey
          ? 'orbit'
          : undefined;
    if (cameraMode) {
      gesture = { kind: 'camera', pointerId: event.pointerId, mode: cameraMode, last: point };
    } else if (event.button === 0 && studio.insideSelection(point)) {
      const apply = studio.beginMove();
      gesture = apply ? { kind: 'move', pointerId: event.pointerId, start: point, apply } : undefined;
    } else if (event.button === 0) {
      gesture = { kind: 'draw', pointerId: event.pointerId, points: [point] };
      onStroke([point]);
    }

    if (gesture) {
      event.preventDefault();
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    }
  });

  createEventListener(surface, 'pointermove', (event) => {
    if (event.pointerType === 'touch' && touches.has(event.pointerId)) {
      touches.set(event.pointerId, local(event));
    }

    if (gesture?.kind === 'pinch') {
      if (touches.size >= 2) {
        const next = pinchOf(touches);
        studio.zoom(gesture.last.spread / Math.max(1, next.spread));
        studio.orbit(next.middle.x - gesture.last.middle.x, next.middle.y - gesture.last.middle.y);
        gesture.last = next;
      }

      return;
    }

    if (!gesture) {
      // Hovering the selected cloud shows that a drag there moves it.
      (event.currentTarget as HTMLElement).style.cursor = studio.insideSelection(local(event)) ? 'move' : '';
      return;
    }

    if (gesture.pointerId !== event.pointerId) {
      return;
    }

    const point = local(event);
    if (gesture.kind === 'draw') {
      const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
      for (const sample of event.getCoalescedEvents?.() ?? [event]) {
        const next = { x: sample.clientX - box.left, y: sample.clientY - box.top };
        const last = gesture.points.at(-1)!;
        if (Math.hypot(next.x - last.x, next.y - last.y) >= 2) {
          gesture.points.push(next);
        }
      }

      onStroke([...gesture.points]);
    } else if (gesture.kind === 'camera') {
      const dx = point.x - gesture.last.x;
      const dy = point.y - gesture.last.y;
      if (gesture.mode === 'orbit') {
        studio.orbit(dx, dy);
      } else {
        studio.pan(dx, dy);
      }

      gesture.last = point;
    } else {
      gesture.apply(point.x - gesture.start.x, point.y - gesture.start.y);
    }
  });

  const finish = (event: PointerEvent) => {
    touches.delete(event.pointerId);
    if (gesture?.kind === 'pinch') {
      if (touches.size < 2) {
        gesture = undefined;
      }

      return;
    }

    if (!gesture || gesture.pointerId !== event.pointerId) {
      return;
    }

    if (gesture.kind === 'draw') {
      const { points } = gesture;
      onStroke(undefined);
      if (event.type === 'pointerup') {
        if (strokeLength(points) < 6) {
          studio.pick(points[0]);
        } else {
          const outline = studio.addStroke(points);
          if (outline) {
            onRelease(outline);
          }
        }
      }
    }

    gesture = undefined;
  };
  createEventListener(surface, 'pointerup', finish);
  createEventListener(surface, 'pointercancel', finish);
  createEventListener(surface, 'contextmenu', (event) => event.preventDefault());
  createEventListener(
    surface,
    'wheel',
    (event) => {
      event.preventDefault();
      // Trackpad pinches arrive as wheel events with ctrlKey and small deltas.
      studio.zoom(Math.exp(event.deltaY * (event.ctrlKey ? 0.01 : 0.0015)));
    },
    { passive: false }
  );
  makeEventListener(window, 'keydown', (event) => {
    if (event.target instanceof HTMLInputElement) {
      return;
    }

    if (event.key === 'Delete' || event.key === 'Backspace') {
      studio.deleteSelected();
    } else if (event.key === 'Escape') {
      studio.deselect();
    }
  });
}

/**
 * Drags a selection frame handle: stretches the selected cloud while the pointer moves, with Shift
 * keeping the frame's proportions. Call from the handle's `pointerdown`; the handle element needs a
 * `data-frame-handle` attribute so the surface leaves the event alone.
 */
export function dragFrameHandle(studio: CloudStudio, handle: FrameHandle, event: PointerEvent) {
  const stretch = studio.beginStretch(handle);
  const target = event.currentTarget;
  if (!stretch || !(target instanceof HTMLElement)) {
    return;
  }

  event.preventDefault();
  target.setPointerCapture(event.pointerId);
  const start = { x: event.clientX, y: event.clientY };
  const move = (next: PointerEvent) => {
    if (next.pointerId === event.pointerId) {
      stretch.move(next.clientX - start.x, next.clientY - start.y, next.shiftKey);
    }
  };
  const end = (next: PointerEvent) => {
    if (next.pointerId === event.pointerId) {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
      stretch.end();
    }
  };
  target.addEventListener('pointermove', move);
  target.addEventListener('pointerup', end);
  target.addEventListener('pointercancel', end);
}

function pinchOf(touches: Map<number, ScreenPoint>) {
  const [a, b] = [...touches.values()];
  return { middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, spread: Math.hypot(a.x - b.x, a.y - b.y) };
}

function strokeLength(points: ScreenPoint[]) {
  return points.slice(1).reduce((sum, point, i) => sum + Math.hypot(point.x - points[i].x, point.y - points[i].y), 0);
}

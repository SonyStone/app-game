import { makeEventListener } from '@solid-primitives/event-listener';
import { createSignal, onCleanup } from 'solid-js';

/** Screen-space geometry, in CSS pixels. Radius must be positive. */
export type AngleRoundnessGeometry = { x: number; y: number; radius: number };

/**
 * Owns angle and roundness plus pointer/keyboard slider bindings under a Solid owner.
 * Angles are integer degrees, counterclockwise from right, wrapped to 0–359; roundness is 1–100%.
 * The caller supplies geometry at press time and renders the returned bindings on focusable elements.
 * Escape, pointercancel, lost capture and window blur restore the press-time values.
 * Roundness preserves the initial grab offset, allowing separated targets on very thin ellipses.
 */
export function createAngleRoundness(options: {
  geometry: () => AngleRoundnessGeometry;
  angle?: number;
  roundness?: number;
}) {
  const [angle, writeAngle] = createSignal(normalizeAngle(options.angle ?? 0));
  const [roundness, writeRoundness] = createSignal(clampRoundness(options.roundness ?? 70));
  const setAngle = (value: number) => writeAngle(normalizeAngle(value));
  const setRoundness = (value: number) => writeRoundness(clampRoundness(value));
  type Drag = {
    id: number;
    kind: 'angle' | 'roundness';
    target: Element;
    geometry: AngleRoundnessGeometry;
    angle: number;
    roundness: number;
    offset: number;
  };
  let drag: Drag | undefined;

  function finish(restore: boolean) {
    const previous = drag;
    drag = undefined;

    if (!previous) {
      return;
    }

    if (restore) {
      setAngle(previous.angle);
      setRoundness(previous.roundness);
    }

    if (previous.target.hasPointerCapture(previous.id)) {
      previous.target.releasePointerCapture(previous.id);
    }
  }

  function bindings(kind: Drag['kind']) {
    return {
      role: 'slider',
      tabindex: 0,
      'aria-label': kind === 'angle' ? 'Brush angle' : 'Brush roundness',
      'aria-valuemin': kind === 'angle' ? 0 : 1,
      'aria-valuemax': kind === 'angle' ? 359 : 100,
      get 'aria-valuenow'() {
        return kind === 'angle' ? angle() : roundness();
      },
      get 'aria-valuetext'() {
        return kind === 'angle' ? `${angle()} degrees` : `${roundness()} percent`;
      },
      onPointerDown(event: PointerEvent & { currentTarget: HTMLElement }) {
        if (drag || event.button !== 0) {
          return;
        }

        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        const geometry = options.geometry();
        drag = {
          id: event.pointerId,
          kind,
          target: event.currentTarget,
          geometry,
          angle: angle(),
          roundness: roundness(),
          offset:
            Math.abs(minorProjection(event.clientX - geometry.x, event.clientY - geometry.y, angle())) -
            (geometry.radius * roundness()) / 100
        };

        // Scripted stories have no native active pointer to capture.
        if (event.isTrusted) {
          event.currentTarget.setPointerCapture(event.pointerId);
        }
      },
      onLostPointerCapture(event: PointerEvent) {
        if (drag?.id === event.pointerId) {
          finish(true);
        }
      },
      onKeyDown(event: KeyboardEvent) {
        if (event.key === 'Escape') {
          finish(true);
          return;
        }

        if (drag) {
          return;
        }

        const step = event.shiftKey ? 10 : 1;
        const direction = ['ArrowUp', 'ArrowRight'].includes(event.key)
          ? 1
          : ['ArrowDown', 'ArrowLeft'].includes(event.key)
            ? -1
            : 0;
        const current = kind === 'angle' ? angle() : roundness();
        const value =
          event.key === 'Home'
            ? kind === 'angle'
              ? 0
              : 1
            : event.key === 'End'
              ? kind === 'angle'
                ? 359
                : 100
              : current + direction * step;

        if (direction || event.key === 'Home' || event.key === 'End') {
          event.preventDefault();
          (kind === 'angle' ? setAngle : setRoundness)(value);
        }
      }
    } as const;
  }

  makeEventListener(window, 'pointermove', (event) => {
    if (!drag || drag.id !== event.pointerId) {
      return;
    }

    const dx = event.clientX - drag.geometry.x;
    const dy = event.clientY - drag.geometry.y;

    if (drag.kind === 'angle') {
      if (Math.hypot(dx, dy) > 2) {
        setAngle((Math.atan2(-dy, dx) * 180) / Math.PI);
      }
    } else {
      setRoundness(((Math.abs(minorProjection(dx, dy, drag.angle)) - drag.offset) / drag.geometry.radius) * 100);
    }
  });
  makeEventListener(window, 'pointerup', (event) => {
    if (drag?.id === event.pointerId) {
      finish(false);
    }
  });
  makeEventListener(window, 'pointercancel', (event) => {
    if (drag?.id === event.pointerId) {
      finish(true);
    }
  });
  makeEventListener(window, 'blur', () => finish(true));
  onCleanup(() => finish(false));

  return {
    angle,
    roundness,
    setAngle,
    setRoundness,
    angleHandle: bindings('angle'),
    roundnessHandle: bindings('roundness')
  };
}

/** Signed distance along the rotated minor axis; movement along the major axis contributes zero. */
export function minorProjection(dx: number, dy: number, angle: number) {
  const radians = (angle * Math.PI) / 180;
  return dx * Math.sin(radians) + dy * Math.cos(radians);
}

/** Source projection, independent of any handle's initial grab offset. */
export function roundnessFromPoint(dx: number, dy: number, angle: number, radius: number) {
  return clampRoundness((Math.abs(minorProjection(dx, dy, angle)) / radius) * 100);
}

function normalizeAngle(value: number) {
  return Number.isFinite(value) ? ((Math.round(value) % 360) + 360) % 360 : 0;
}

function clampRoundness(value: number) {
  return Number.isFinite(value) ? Math.max(1, Math.min(100, Math.round(value))) : 1;
}

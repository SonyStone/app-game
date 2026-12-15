import { createEventListener } from '@solid-primitives/event-listener';
import { createSignal, onCleanup } from 'solid-js';
import { createDial, type Point } from './createDial';

/**
 * Binds a touch jog dial to one element under the current Solid owner. History must
 * remain fixed during a gesture. `onChange` selects an absolute history index.
 * Pens pass through; palms and touches within 600 ms of a local pen are ignored.
 * A second local finger replays the first press at its current position for the
 * element's own pinch handler. Give the element `touch-action: none`.
 */
export function createRewind(options: {
  /** Stable gesture surface; bindings follow its accessor. */
  element: () => HTMLElement | undefined;
  /** Center in client pixels, sampled when the gesture starts. */
  center: () => Point;
  /** Current history index and last available index, both inclusive. */
  index: () => number;
  max: () => number;
  onChange: (index: number) => void;
  /** Start band around the center, defaults to 24..100 CSS px. */
  innerRadius?: number;
  outerRadius?: number;
}) {
  const [dial, setDial] = createSignal<RewindDial>();
  let turning:
    | {
        id: number;
        dial: ReturnType<typeof createDial>;
        origin: number;
        center: Point;
        point: Point;
        start: number;
        applied: number;
      }
    | undefined;
  const fingers = new Set<number>();
  let penSeen = -Infinity;
  let handing = false;
  const capture = { capture: true, passive: false };

  createEventListener(
    options.element,
    'pointerdown',
    (event) => {
      if (event.pointerType === 'pen') {
        penSeen = event.timeStamp;
        return;
      }

      if (event.pointerType !== 'touch' || handing) {
        return;
      }

      if (turning) {
        handOver();
        fingers.add(event.pointerId);
        return;
      }

      const point = { x: event.clientX, y: event.clientY };
      const center = options.center();
      const distance = Math.hypot(point.x - center.x, point.y - center.y);
      const first = fingers.size === 0;
      fingers.add(event.pointerId);

      if (
        !first ||
        event.timeStamp - penSeen < 600 ||
        Math.max(event.width, event.height) > 56 ||
        distance <= (options.innerRadius ?? 24) ||
        distance > (options.outerRadius ?? 100)
      ) {
        return;
      }

      consume(event);
      turning = {
        id: event.pointerId,
        dial: createDial(center, point, step),
        origin: options.index(),
        center,
        point,
        start: Math.atan2(point.y - center.y, point.x - center.x),
        applied: 0
      };
      show();
    },
    capture
  );

  createEventListener(options.element, 'pointermove', (event) => {
    if (event.pointerType === 'pen') {
      penSeen = event.timeStamp;
    }
  });

  createEventListener(
    window,
    'pointermove',
    (event) => {
      if (turning?.id !== event.pointerId) {
        return;
      }

      consume(event);
      turning.point = { x: event.clientX, y: event.clientY };
      const requested = turning.dial.move(turning.point);
      const index = Math.max(0, Math.min(options.max(), turning.origin + requested));
      const applied = index - turning.origin;

      if (applied !== turning.applied) {
        options.onChange(index);
      }

      turning.applied = applied;
      turning.dial.limit(applied);
      show();
    },
    capture
  );

  createEventListener(
    window,
    ['pointerup', 'pointercancel'],
    (event) => {
      fingers.delete(event.pointerId);
      if (turning?.id === event.pointerId) {
        consume(event);
        turning = undefined;
        setDial(undefined);
      }
    },
    capture
  );
  createEventListener(window, 'blur', () => {
    turning = undefined;
    fingers.clear();
    setDial(undefined);
  });
  onCleanup(() => {
    turning = undefined;
    fingers.clear();
  });

  return { dial };

  function show() {
    if (!turning) {
      return;
    }

    setDial({
      center: turning.center,
      radius: Math.hypot(turning.point.x - turning.center.x, turning.point.y - turning.center.y),
      start: turning.start,
      turned: turning.dial.turned(),
      steps: turning.applied,
      step
    });
  }

  function handOver() {
    const finger = turning;
    turning = undefined;
    setDial(undefined);
    const element = options.element();
    if (!finger || !element) {
      return;
    }

    handing = true;
    try {
      element.dispatchEvent(
        new PointerEvent('pointerdown', {
          pointerId: finger.id,
          pointerType: 'touch',
          isPrimary: true,
          clientX: finger.point.x,
          clientY: finger.point.y,
          button: 0,
          buttons: 1,
          width: 1,
          height: 1,
          pressure: 0.5,
          bubbles: true,
          cancelable: true,
          composed: true
        })
      );
    } finally {
      handing = false;
    }
  }
}

/** Geometry of the active finger's ring; angles are radians, clockwise positive. */
export type RewindDial = {
  center: Point;
  radius: number;
  start: number;
  turned: number;
  steps: number;
  step: number;
};

function consume(event: Event) {
  event.preventDefault();
  event.stopImmediatePropagation();
}

const step = (24 * Math.PI) / 180;

import { createEventListener } from '@solid-primitives/event-listener';
import { createEffect, createSignal, onCleanup, type Accessor } from 'solid-js';
import { createParallaxMotion } from './createParallaxMotion';

/** Bind one shared controller to a scene; hasVisibleLayers reports whether any depth plane intersects the viewport. Offscreen or reduced-motion scenes release input and cancel their RAF. */
export function createParallaxScene(element: Accessor<HTMLElement | undefined>, hasVisibleLayers: Accessor<boolean>) {
  const motion = createParallaxMotion({ hoverOnly: true, limitX: 48, limitY: 48 });
  const [offset, setOffset] = createSignal({ x: 0, y: 0 });
  const query = typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)') : undefined;
  const [reduced, setReduced] = createSignal(query?.matches ?? false);
  createEventListener(query, 'change', () => setReduced(query?.matches ?? false));
  const [gyro, setGyro] = createSignal(false);
  const [gyroMessage, setGyroMessage] = createSignal('Enable tilt');
  const active = () => hasVisibleLayers() && !reduced();
  let frame = 0;
  let disposed = false;

  onCleanup(() => {
    disposed = true;
    cancelAnimationFrame(frame);
  });

  const point = (event: PointerEvent) => {
    if (!event.isPrimary) {
      return;
    }

    const box = element()!.getBoundingClientRect();
    motion.pointer(
      ((event.clientX - box.left) / box.width - 0.5) * 2,
      ((event.clientY - box.top) / box.height - 0.5) * 2
    );
  };
  createEventListener(() => (active() ? element() : undefined), ['pointermove', 'pointerdown'], point);
  createEventListener(
    () => (active() ? element() : undefined),
    ['pointerleave', 'pointerup', 'pointercancel'],
    (event) => {
      if (!event.isPrimary) {
        return;
      }

      if (event.type === 'pointerleave' || event.pointerType !== 'mouse') {
        motion.pointer(0, 0, false);
      }
    }
  );
  createEventListener(
    () => (active() && gyro() ? window : undefined),
    'deviceorientation',
    (event) => {
      if (event.beta !== null && event.gamma !== null) {
        motion.orientation(event.beta, event.gamma, performance.now());
      }
    }
  );
  createEffect(active, (running) => {
    cancelAnimationFrame(frame);
    setOffset(motion.reset());
    if (!running) {
      return;
    }

    const tick = () => {
      const target = element();
      if (target) {
        setOffset(motion.step(target.clientWidth, target.clientHeight, performance.now()));
      }

      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  });

  return {
    offset,
    gyro,
    gyroMessage,
    reduced,
    /** Request permission only from a user gesture. Unsupported/denied devices keep pointer input. */
    async toggleGyro() {
      if (gyro()) {
        setGyro(false);
        motion.reset();
        setGyroMessage('Enable tilt');
        return;
      }

      const api = window.DeviceOrientationEvent as typeof DeviceOrientationEvent & {
        requestPermission?: () => Promise<string>;
      };
      if (!api) {
        setGyroMessage('Tilt unavailable');
        return;
      }

      try {
        const permission = await api.requestPermission?.();
        if (disposed) {
          return;
        }

        if (permission && permission !== 'granted') {
          setGyroMessage('Tilt denied');
          return;
        }

        motion.reset();
        setGyro(true);
        setGyroMessage('Disable tilt');
      } catch {
        if (!disposed) {
          setGyroMessage('Tilt unavailable');
        }
      }
    }
  };
}

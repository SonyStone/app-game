import { createEventListener } from '@solid-primitives/event-listener';
import { createEffect, createSignal, type Accessor } from 'solid-js';

/** A point in the playfield's CSS pixel coordinates. */
export type Point = { x: number; y: number };

/**
 * Follow mouse/pen events independently of the game clock. Create under a Solid owner.
 * `active` should exclude menus, finished matches and spectators. Touch never aims here.
 * The positioned marker is centered on its origin; give it pointer-events: none.
 * Cursor ownership and listeners follow target replacement and restore on disposal.
 */
export function createReticle(options: {
  target: Accessor<HTMLElement | undefined>;
  active: Accessor<boolean>;
  marker: Accessor<HTMLElement | undefined>;
}) {
  const active = () => options.active() && !!options.target();
  const [position, setPosition] = createSignal<Point>();
  createEffect(
    () => ({ target: options.target(), active: options.active() }),
    () => setPosition(undefined)
  );
  const target = () => (active() ? options.target() : undefined);
  const move = (event: PointerEvent) => {
    if (event.pointerType === 'touch') {
      return;
    }

    const box = options.target()!.getBoundingClientRect();
    const at = { x: event.clientX - box.left, y: event.clientY - box.top };
    // Write the visual in the event itself, without waiting for the simulation or an effect.
    options.marker()?.style.setProperty('transform', `translate(${at.x}px, ${at.y}px)`);
    setPosition(at);
  };
  createEventListener(target, ['pointermove', 'pointerdown', 'pointerover'], move);
  createEventListener(target, ['pointerleave', 'pointercancel'], () => setPosition(undefined));
  createEffect(
    () => target(),
    (element) => {
      if (!element) {
        return;
      }

      const previous = element.style.getPropertyValue('cursor');
      const priority = element.style.getPropertyPriority('cursor');
      element.style.setProperty('cursor', 'none');
      return () => {
        if (previous) {
          element.style.setProperty('cursor', previous, priority);
        } else {
          element.style.removeProperty('cursor');
        }
      };
    }
  );

  return { position, active, visible: () => active() && position() !== undefined };
}

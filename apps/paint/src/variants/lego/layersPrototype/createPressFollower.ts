import { onCleanup } from 'solid-js';

/**
 * Follows presses for a component: the returned `follow` listens on the window, in the capture phase, for one press's
 * moves and its end (`pointerup` or `pointercancel`) and returns the stop that removes those listeners. Presses still
 * under way stop when the owner is disposed, so a view closed mid-press (by the back gesture, say) gets none of their
 * later events and sends no command. Several presses may be followed at once. Create it under the component's owner.
 */
export function createPressFollower() {
  const active = new Set<() => void>();
  onCleanup(() => {
    for (const stop of active) {
      stop();
    }
  });

  return (handlers: { move: (event: PointerEvent) => void; end: (event: PointerEvent) => void }) => {
    const stop = () => {
      active.delete(stop);
      window.removeEventListener('pointermove', handlers.move, true);
      window.removeEventListener('pointerup', handlers.end, true);
      window.removeEventListener('pointercancel', handlers.end, true);
    };

    active.add(stop);
    window.addEventListener('pointermove', handlers.move, true);
    window.addEventListener('pointerup', handlers.end, true);
    window.addEventListener('pointercancel', handlers.end, true);
    return stop;
  };
}

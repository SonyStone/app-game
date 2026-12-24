import { createEventListener } from '@solid-primitives/event-listener';
import { onCleanup } from 'solid-js';
import styles from './PointerIndicator.module.css';

/** A passive marker for screen recordings. Follow the actual tip, including hover replayed by the Android shell. */
export function PointerIndicator() {
  let marker!: HTMLDivElement;
  let active: number | undefined;
  let fade: ReturnType<typeof setTimeout> | undefined;
  const capture = { capture: true, passive: true };

  function clear() {
    clearTimeout(fade);
    active = undefined;
    marker.removeAttribute('data-phase');
  }

  function follow(event: PointerEvent) {
    // An incidental touch or a late hover replay must not move the marker off a pen stroke.
    if (active !== undefined && event.pointerId !== active && event.pointerType !== 'pen') {
      return;
    }

    const pressed = event.buttons !== 0 || event.type === 'pointerdown';
    if (active !== undefined && !pressed && event.type !== 'pointerup') {
      return;
    }

    clearTimeout(fade);
    active = pressed ? event.pointerId : undefined;
    if (marker.showPopover && !marker.matches(':popover-open')) {
      marker.showPopover();
    }

    marker.style.transform = `translate3d(${event.clientX}px, ${event.clientY}px, 0)`;
    if (event.type === 'pointerup') {
      marker.dataset.phase = 'release';
      fade = setTimeout(clear, 220);
    } else {
      marker.dataset.phase = pressed ? 'press' : 'hover';
    }
  }

  createEventListener(window, ['pointerdown', 'pointermove', 'pointerup'], follow, capture);
  createEventListener(
    window,
    ['pointercancel', 'pointerout'],
    (event) => {
      if (
        event.type === 'pointercancel'
          ? event.pointerId === active
          : !event.relatedTarget && marker.dataset.phase === 'hover'
      ) {
        clear();
      }
    },
    capture
  );
  createEventListener(window, 'blur', clear);
  onCleanup(() => clearTimeout(fade));

  return (
    <div
      ref={(element) => {
        marker = element;
      }}
      popover="manual"
      aria-hidden="true"
      class={styles.indicator}
      data-pointer-indicator=""
    />
  );
}

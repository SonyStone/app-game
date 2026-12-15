import { makeEventListener } from '@solid-primitives/event-listener';
import { createSignal, onCleanup } from 'solid-js';

/**
 * Trailing actions for one row. Create under a Solid owner and share `revealed`/`reveal` across siblings.
 * Bind `props` to the moving foreground, with `touch-action: none`; scrolling is performed explicitly.
 * A press can begin on any nested control. Clicks after a drag are suppressed in capture phase.
 * Width is measured at press time. Cancellation restores the settled state; disposal releases capture.
 * Optional reordering receives total vertical displacement at release, including grip-started drags.
 */
export function createSwipeRow(options: {
  id: string;
  actionsWidth: () => number;
  list: () => HTMLElement;
  revealed: () => string | undefined;
  reveal: (id: string | undefined) => void;
  onReorder?: (dy: number) => void;
}) {
  const [dragOffset, setDragOffset] = createSignal<number>();
  let session:
    | {
        pointerId: number;
        target: HTMLElement;
        x: number;
        y: number;
        base: number;
        width: number;
        scrollTop: number;
        mode: RowMode | undefined;
        moved: boolean;
        dx: number;
        dy: number;
      }
    | undefined;
  let suppressClick = false;
  const open = () => options.revealed() === options.id;
  const offset = () => dragOffset() ?? (open() ? -options.actionsWidth() : 0);
  const reveal = () => options.reveal(options.id);
  const close = () => options.reveal(undefined);

  const releaseCapture = () => {
    const current = session;
    session = undefined;
    if (current?.target.hasPointerCapture(current.pointerId)) {
      current.target.releasePointerCapture(current.pointerId);
    }
  };
  const finish = (event: PointerEvent, cancelled: boolean) => {
    if (!session || event.pointerId !== session.pointerId) {
      return;
    }

    const finished = session;
    releaseCapture();
    setDragOffset(undefined);
    if (cancelled) {
      return;
    }

    if (finished.moved && finished.mode === 'swipe') {
      options.reveal(shouldReveal(finished.base + finished.dx, finished.width) ? options.id : undefined);
    } else if (finished.moved && finished.mode === 'reorder') {
      options.onReorder?.(finished.dy);
    }
  };

  makeEventListener(
    window,
    'pointermove',
    (event) => {
      if (!session || event.pointerId !== session.pointerId) {
        return;
      }

      session.dx = event.clientX - session.x;
      session.dy = event.clientY - session.y;
      if (!session.moved && Math.hypot(session.dx, session.dy) < 6) {
        return;
      }

      if (!session.moved) {
        session.target.setPointerCapture(session.pointerId);
      }
      session.moved = true;
      suppressClick = true;
      if (!session.mode) {
        const list = options.list();
        session.mode = decideRowMode(session.dx, session.dy, list.scrollHeight > list.clientHeight + 1);
        if (session.mode === 'swipe' && !open()) {
          close();
        }
      }

      event.preventDefault();
      if (session.mode === 'scroll') {
        options.list().scrollTop = session.scrollTop - session.dy;
      } else if (session.mode === 'swipe') {
        setDragOffset(swipeOffset(session.base + session.dx, session.width));
      }
    },
    { passive: false }
  );
  makeEventListener(window, 'pointerup', (event) => finish(event, false));
  makeEventListener(window, 'pointercancel', (event) => finish(event, true));
  onCleanup(releaseCapture);

  return {
    open,
    offset,
    reveal,
    close,
    dragging: () => dragOffset() !== undefined,
    props: {
      onPointerDown(event: PointerEvent & { currentTarget: HTMLElement }) {
        if (session || event.button !== 0) {
          return;
        }

        suppressClick = false;
        const target = event.currentTarget;
        session = {
          pointerId: event.pointerId,
          target,
          x: event.clientX,
          y: event.clientY,
          base: open() ? -options.actionsWidth() : 0,
          width: options.actionsWidth(),
          scrollTop: options.list().scrollTop,
          mode: event.target instanceof Element && event.target.closest('[data-swipe-grip]') ? 'reorder' : undefined,
          moved: false,
          dx: 0,
          dy: 0
        };
      },
      onLostPointerCapture(event: PointerEvent & { currentTarget: HTMLElement }) {
        // Touch transfers implicit capture from a nested control to the foreground.
        if (event.target === event.currentTarget) {
          finish(event, true);
        }
      },
      'on:click': {
        capture: true,
        handleEvent(event: MouseEvent) {
          if (suppressClick && event.detail !== 0) {
            event.preventDefault();
            event.stopPropagation();
            suppressClick = false;
          }
        }
      }
    }
  };
}

/** The first meaningful move locks the axis; a tie is vertical, and a grip always reorders. */
export function decideRowMode(dx: number, dy: number, scrolls: boolean, grip = false): RowMode {
  return grip ? 'reorder' : Math.abs(dx) > Math.abs(dy) ? 'swipe' : scrolls ? 'scroll' : 'reorder';
}

/** No velocity rule: exactly half closes; strictly past half opens, including a previously open row's base. */
export function shouldReveal(offset: number, actionsWidth: number) {
  return offset < -actionsWidth / 2;
}

/** Block travel to the right and apply 0.3 resistance beyond the trailing action width. */
export function swipeOffset(offset: number, actionsWidth: number) {
  return offset > 0 ? 0 : offset < -actionsWidth ? -actionsWidth + (offset + actionsWidth) * 0.3 : offset;
}

/** Mutually exclusive interpretations of a row drag. */
export type RowMode = 'swipe' | 'scroll' | 'reorder';

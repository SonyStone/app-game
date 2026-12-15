import { createEventListener } from '@solid-primitives/event-listener';
import { createSignal, onCleanup, Show } from 'solid-js';
import { GpuView } from '../../src/gpu/GpuView';
import { createPaperRenderer, paintedScene } from '../../src/gpu/paper/paper';

import { createTouchShortcuts, type TouchPoint } from './createTouchShortcuts';
import styles from './Demo.module.css';

/** Painted paper sharing navigation with tap shortcuts and a press-and-hold ring. */
export default function Demo() {
  const [undo, setUndo] = createSignal(0);
  const [redo, setRedo] = createSignal(0);
  const [message, setMessage] = createSignal('Two fingers undo · three redo');
  const [camera, setCamera] = createSignal({ x: 0, y: 0, scale: 1 });
  let surface!: HTMLDivElement;
  const pointers = new Map<number, TouchPoint>();
  const captures = new Set<number>();
  const tap = (fingers: number) => {
    if (fingers === 2) {
      setUndo((n) => n + 1);
      setMessage('Two-finger tap · camera restored');
    } else if (fingers === 3) {
      setRedo((n) => n + 1);
      setMessage('Three-finger tap · camera restored');
    }
  };
  const hold = () => setMessage('Hold recognized · navigation locked');
  const { down, move, up, cancel, ring, canNavigate } = createTouchShortcuts({
    onTap: tap,
    onHold: hold,
    snapshot: camera,
    restore: setCamera
  });
  const local = (event: PointerEvent) => {
    const box = surface.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const release = (id: number) => {
    captures.delete(id);
    if (surface.hasPointerCapture(id)) {
      surface.releasePointerCapture(id);
    }
  };
  const clear = () => {
    pointers.clear();
    for (const id of captures) {
      release(id);
    }
  };
  const abort = () => {
    cancel();
    clear();
  };
  onCleanup(clear);
  createEventListener(window, 'blur', abort);
  createEventListener(window, 'pointermove', (event) => {
    if (!pointers.has(event.pointerId)) {
      return;
    }

    const before = metrics(pointers);
    const point = local(event);
    pointers.set(event.pointerId, point);
    move(event.pointerId, point);
    const after = metrics(pointers);
    if (canNavigate()) {
      setCamera((view) => {
        const scale = Math.max(0.4, Math.min(3, view.scale * (before.distance ? after.distance / before.distance : 1)));
        const ratio = scale / view.scale;
        return { x: after.x - (before.x - view.x) * ratio, y: after.y - (before.y - view.y) * ratio, scale };
      });
    }
  });
  createEventListener(window, 'pointerup', (event) => {
    if (pointers.delete(event.pointerId)) {
      up(event.pointerId, local(event));
      release(event.pointerId);
    }
  });
  createEventListener(window, 'pointercancel', (event) => {
    if (pointers.has(event.pointerId)) {
      abort();
    }
  });

  return (
    <div class={styles.root}>
      <div class={styles.toolbar} data-part="history">
        <button aria-label="Undo" onClick={() => tap(2)}>
          ↶ <b data-hint>{undo()}</b>
        </button>
        <button aria-label="Redo" onClick={() => tap(3)}>
          ↷ <b data-hint>{redo()}</b>
        </button>
        <button
          data-hint
          onClick={() => {
            abort();
            setCamera({ x: 0, y: 0, scale: 1 });
          }}
        >
          Reset view
        </button>
      </div>
      <div
        ref={(element) => {
          surface = element;
        }}
        class={styles.canvas}
        data-part="canvas"
        tabindex={0}
        role="group"
        aria-label="Gesture canvas. Drag to pan, pinch to zoom, hold to sample. Enter samples, Control Z undoes, Control Shift Z redoes."
        onContextMenu={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          if (event.button !== 0) {
            return;
          }

          event.preventDefault();
          surface.focus({ preventScroll: true });
          const point = local(event);
          pointers.set(event.pointerId, point);
          down(event.pointerId, point);
          if (event.isTrusted) {
            surface.setPointerCapture(event.pointerId);
            captures.add(event.pointerId);
          }
        }}
        onLostPointerCapture={(event) => {
          if (captures.has(event.pointerId)) {
            abort();
          }
        }}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
            event.preventDefault();
            tap(event.shiftKey ? 3 : 2);
          } else if (event.key === 'Enter') {
            setMessage('Sample at canvas center');
          } else if (event.key === 'Escape') {
            abort();
          }
        }}
      >
        <div
          class={styles.view}
          data-part="view"
          style={{ transform: `translate(${camera().x}px, ${camera().y}px) scale(${camera().scale})` }}
        >
          <GpuView class={styles.paint} state={paintedScene} renderer={createPaperRenderer} />
        </div>
        <span data-hint class={styles.zoom}>
          {Math.round(camera().scale * 100)}%
        </span>
        <Show when={ring()}>
          {(state) => (
            <div
              class={styles.ring}
              data-part="hold-ring"
              data-held={state().held}
              style={{ left: `${state().point.x}px`, top: `${state().point.y}px` }}
            >
              <svg viewBox="0 0 48 48" aria-hidden="true">
                <circle cx="24" cy="24" r="20" />
              </svg>
              <span>{state().held ? '✓' : '+'}</span>
            </div>
          )}
        </Show>
      </div>
      <div data-hint class={styles.status} data-part="status" aria-live="polite">
        {message()}
      </div>
      <div data-hint class={styles.hint}>
        Hold still to sample · drag or pinch to navigate
      </div>
    </div>
  );
}

/** Centroid and pair distance for the demo's incremental camera transform. */
function metrics(points: Map<number, TouchPoint>) {
  const values = [...points.values()];
  const first = values[0]!;
  const second = values[1];
  return {
    x: values.reduce((sum, point) => sum + point.x, 0) / values.length,
    y: values.reduce((sum, point) => sum + point.y, 0) / values.length,
    distance: second ? Math.hypot(second.x - first.x, second.y - first.y) : 0
  };
}

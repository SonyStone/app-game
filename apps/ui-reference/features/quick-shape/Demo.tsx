import { createEventListener } from '@solid-primitives/event-listener';
import { createResizeObserver } from '@solid-primitives/resize-observer';
import { createSignal, onSettled } from 'solid-js';
import { GpuView } from '../../src/gpu/GpuView';
import { createPaperRenderer, dabStroke } from '../../src/gpu/paper/paper';

import { createHoldToSnap } from './createHoldToSnap';
import styles from './Demo.module.css';
import { recognise } from './recognise';

/** Single-stroke drawing pad with hold recognition and continued shape adjustment. */
export default function Demo() {
  const [canvas, setCanvas] = createSignal<HTMLDivElement>();
  const [scene, setScene] = createSignal({ width: 300, height: 240, dabs: dabStroke([]) });
  const [hint, setHint] = createSignal('Draw, then hold still');
  let pointer: number | undefined;
  const fingers = new Set<number>();
  let shift = false;
  let frame: number | undefined;
  let hintTimer: ReturnType<typeof setTimeout> | undefined;
  const pad = createHoldToSnap({ recognise, onChange: changed });

  createResizeObserver(() => canvas(), schedule);
  createEventListener(window, 'pointermove', (event) => {
    if (event.pointerId === pointer) {
      pad.move(point(event));
    }
  });
  createEventListener(window, ['pointerup', 'pointercancel'], (event) => {
    if (fingers.delete(event.pointerId)) {
      pad.constrain(shift || fingers.size > 0);
    }

    if (event.pointerId !== pointer) {
      return;
    }

    if (event.type === 'pointerup') {
      pad.move(point(event));
      pad.end();
    } else {
      pad.cancel();
    }

    release();
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => setHint('Draw, then hold still'), 900);
  });
  createEventListener(
    () => canvas(),
    ['keydown', 'keyup'],
    (event) => {
      if (event.key === 'Shift') {
        shift = event.shiftKey;
        pad.constrain(shift || fingers.size > 0);
      }

      if (event.type === 'keydown' && event.key === 'Escape') {
        pad.cancel();
        release();
      }
    }
  );
  onSettled(() => {
    schedule();
    return () => {
      pad.dispose();
      release();
      clearTimeout(hintTimer);
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
      }
    };
  });

  return (
    <div class={styles.root} data-part="pad">
      <header data-hint>
        <button
          data-part="clear"
          onClick={() => {
            pad.cancel();
            release();
          }}
        >
          Clear
        </button>
      </header>
      <div
        class={styles.pad}
        ref={setCanvas}
        data-part="canvas"
        tabindex={0}
        aria-label="Drawing pad. Draw a line or ellipse and hold for half a second. Shift or another finger constrains. Escape clears."
        onPointerDown={(event) => {
          if (pointer !== undefined) {
            if (event.pointerType === 'touch' && pad.shape) {
              fingers.add(event.pointerId);
              pad.constrain(true);
            }
            return;
          }

          if (event.button !== 0) {
            return;
          }

          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          clearTimeout(hintTimer);
          pointer = event.pointerId;
          shift = event.shiftKey;
          pad.constrain(shift);
          // Scripted pointers have no native capture slot.
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            /* Synthetic input. */
          }
          pad.begin(point(event));
        }}
        onLostPointerCapture={(event) => {
          if (event.pointerId === pointer) {
            pad.cancel();
            release();
          }
        }}
      >
        <GpuView class={styles.paint} state={scene} renderer={createPaperRenderer} />
      </div>
      <div data-hint class={styles.hint} data-part="hint" role="status">
        {hint()}
      </div>
      <footer data-hint>
        Hold 500 ms · Move to adjust
        <br />
        Shift / extra finger constrains
      </footer>
    </div>
  );

  function changed() {
    setHint(
      pad.shape
        ? pad.shape.kind === 'line'
          ? 'Line detected · move to adjust'
          : 'Ellipse detected · move to adjust'
        : pad.active
          ? 'Keep drawing, then hold…'
          : 'Draw, then hold still'
    );
    schedule();
  }

  function release() {
    const id = pointer;
    pointer = undefined;
    fingers.clear();
    const element = canvas();
    if (id !== undefined && element?.hasPointerCapture(id)) {
      element.releasePointerCapture(id);
    }
  }

  function point(event: PointerEvent) {
    const box = canvas()!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  function schedule() {
    frame ??= requestAnimationFrame(draw);
  }

  function draw() {
    frame = undefined;
    const element = canvas();
    if (!element) {
      return;
    }
    const { width, height } = element.getBoundingClientRect();
    const shape = pad.shape;
    const points =
      shape?.kind === 'line'
        ? [shape.start, shape.end]
        : shape?.kind === 'ellipse'
          ? Array.from({ length: 129 }, (_, i) => {
              const t = (i / 128) * Math.PI * 2;
              const x = Math.cos(t) * shape.rx;
              const y = Math.sin(t) * shape.ry;
              return {
                x: shape.center.x + x * Math.cos(shape.rotation) - y * Math.sin(shape.rotation),
                y: shape.center.y + x * Math.sin(shape.rotation) + y * Math.cos(shape.rotation)
              };
            })
          : [...pad.points];
    setScene({ width, height, dabs: dabStroke(points, 5, [0.15, 0.33, 0.44], 0.7) });
  }
}

import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createSignal, onCleanup } from 'solid-js';
import { createDocumentRenderer } from '../../src/gpu/document/documentRenderer';
import { GpuView } from '../../src/gpu/GpuView';
import { createViewport, wheelPixels } from './createViewport';
import styles from './Demo.module.css';

/** GPU document with immediate pan, anchored wheel zoom and two-finger rotation. */
export default function Demo() {
  const [element, setElement] = createSignal<HTMLDivElement>();
  const size = createElementSize(element);
  const { view, fit, actualSize, panBy, zoomAt, begin, move, end, cancel } = createViewport({
    size: () => ({ width: size.width ?? 240, height: size.height ?? 200 }),
    bounds: { x: 0, y: 0, width: 320, height: 240 }
  });
  const captured = new Set<number>();
  const local = (event: { clientX: number; clientY: number }) => {
    const box = element()!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const finish = (event: PointerEvent) => {
    if (!captured.delete(event.pointerId)) {
      return;
    }

    end(event.pointerId);
    if (element()?.hasPointerCapture(event.pointerId)) {
      element()!.releasePointerCapture(event.pointerId);
    }
  };
  const clear = () => {
    cancel();
    for (const id of captured) {
      if (element()?.hasPointerCapture(id)) {
        element()!.releasePointerCapture(id);
      }
    }

    captured.clear();
  };
  onCleanup(clear);
  createEventListener(window, 'blur', clear);
  createEventListener(window, 'pointermove', (event) => {
    if (captured.has(event.pointerId)) {
      move(event.pointerId, local(event));
    }
  });
  createEventListener(window, ['pointerup', 'pointercancel'], finish);
  createEventListener(
    element,
    'wheel',
    (event: WheelEvent) => {
      event.preventDefault();
      const delta = Math.max(-400, Math.min(400, wheelPixels(event.deltaY, event.deltaMode, size.height ?? 200)));
      zoomAt(Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0015)), local(event));
    },
    { passive: false }
  );

  return (
    <div class={styles.root}>
      <div class={styles.toolbar} data-part="controls" role="group" aria-label="Viewport controls">
        <button data-part="fit" onClick={fit} aria-label="Fit document">
          ⛶
        </button>
        <button onClick={actualSize} aria-label="Actual size">
          1:1
        </button>
        <button onClick={() => zoomAt(1 / 1.25)} aria-label="Zoom out">
          −
        </button>
        <output data-hint data-part="readout" aria-label="Zoom and rotation">
          {Math.round(view().scale * 100)}% · {Math.round((view().rotation * 180) / Math.PI)}°
        </output>
        <button data-part="zoom-in" onClick={() => zoomAt(1.25)} aria-label="Zoom in">
          +
        </button>
      </div>
      <div
        ref={setElement}
        class={styles.viewport}
        data-part="viewport"
        tabindex={0}
        role="region"
        aria-label="Document viewport. Drag to pan, wheel to zoom, pinch to rotate. Arrow keys pan, plus and minus zoom, zero fits, one shows actual size."
        onPointerDown={(event) => {
          // As in Paint, a pen keeps its drawing role; this demo has no drawing tool.
          if (event.pointerType === 'pen' || (event.button !== 0 && event.button !== 1)) {
            return;
          }

          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          captured.add(event.pointerId);
          begin(event.pointerId, local(event));
          if (event.isTrusted) {
            event.currentTarget.setPointerCapture(event.pointerId);
          }
        }}
        onLostPointerCapture={finish}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 160 : 40;
          const deltas: Record<string, { x: number; y: number }> = {
            ArrowLeft: { x: step, y: 0 },
            ArrowRight: { x: -step, y: 0 },
            ArrowUp: { x: 0, y: step },
            ArrowDown: { x: 0, y: -step }
          };
          const delta = deltas[event.key];
          if (delta) {
            event.preventDefault();
            panBy(delta);
          } else if (['+', '=', '-', '0', '1', 'Escape'].includes(event.key)) {
            event.preventDefault();
            if (event.key === '0') {
              fit();
            } else if (event.key === '1') {
              actualSize();
            } else if (event.key === 'Escape') {
              clear();
            } else {
              zoomAt(event.key === '-' ? 1 / 1.25 : 1.25);
            }
          }
        }}
      >
        <div class={styles.scene} data-part="document">
          <GpuView
            class={styles.gpu}
            renderer={createDocumentRenderer}
            state={() => ({ ...view(), pages: [{ x: 0, y: 0, width: 320, height: 240 }] })}
          />
        </div>
      </div>
      <p data-hint class={styles.hint}>
        Drag to pan · Wheel to zoom · Pinch + twist
      </p>
    </div>
  );
}

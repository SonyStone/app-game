import { createEventListener } from '@solid-primitives/event-listener';
import { createResizeObserver } from '@solid-primitives/resize-observer';
import { createSignal, For, onCleanup, Show } from 'solid-js';
import { GpuView } from '../../src/gpu/GpuView';
import { createPaperRenderer, paintedScene, samplePaper } from '../../src/gpu/paper/paper';

import { createLoupe, placeLoupe, type LoupePoint } from './createLoupe';
import styles from './Demo.module.css';

/** A small painted layer with hover preview, release-to-pick, and finger-safe placement. */
export default function Demo() {
  const scene = paintedScene();
  const [surface, setSurface] = createSignal<HTMLDivElement>();
  const [bounds, setBounds] = createSignal({ width: 240, height: 180 });
  const [current, setCurrent] = createSignal('#696969');
  const [armed, setArmed] = createSignal(true);
  let active: number | undefined;
  let keyboardPoint = { x: 120, y: 90 };
  const [status, setStatus] = createSignal('Preview, then release to pick');
  const read = (point: LoupePoint) => {
    return samplePaper(scene, (point.x / bounds().width) * scene.width, (point.y / bounds().height) * scene.height);
  };
  const { view, hover, begin, move, release, cancel } = createLoupe({
    pick: async (point) => read(point),
    preview: async (point) => read(point),
    apply: (colour) => {
      setCurrent(colour);
      setStatus(`Picked ${colour}`);
    },
    onError: () => setStatus('Sample unavailable')
  });
  const diameter = () => Math.min(120, Math.max(76, bounds().height * 0.4));
  const placement = () => placeLoupe(view()!.point, view()!.pointerType, bounds(), diameter(), 18);
  const point = (event: PointerEvent) => {
    const box = surface()!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const dropCapture = () => {
    const id = active;
    active = undefined;
    if (id !== undefined && surface()?.hasPointerCapture(id)) {
      surface()!.releasePointerCapture(id);
    }
  };
  createResizeObserver(surface, ({ width, height }) => {
    setBounds({ width, height });
  });
  createEventListener(window, 'pointermove', (event) => {
    if (active === event.pointerId) {
      move(point(event), event.pointerId);
    }
  });
  createEventListener(window, 'pointerup', (event) => {
    if (active === event.pointerId) {
      void release(point(event), event.pointerId);
      dropCapture();
    }
  });
  createEventListener(window, 'pointercancel', (event) => {
    if (active === event.pointerId) {
      cancel(event.pointerId);
      dropCapture();
    }
  });
  createEventListener(window, 'blur', () => {
    cancel();
    dropCapture();
  });
  onCleanup(dropCapture);

  return (
    <div class={styles.root}>
      <div class={styles.toolbar}>
        <button
          data-part="tool"
          aria-label="Eyedropper"
          aria-pressed={armed() ? 'true' : 'false'}
          onClick={() => {
            setArmed(!armed());
            cancel();
            dropCapture();
          }}
        >
          ◉
        </button>
        <span
          data-part="current"
          class={styles.swatch}
          style={{ background: current() }}
          aria-label={`Current colour ${current()}`}
        />
      </div>
      <div
        ref={setSurface}
        class={styles.surface}
        data-part="canvas"
        tabindex={0}
        role="group"
        aria-label="Sample canvas. Arrows preview, Enter picks, Escape cancels."
        onPointerDown={(event) => {
          if (event.button !== 0 || (!armed() && !event.altKey)) {
            return;
          }

          event.preventDefault();
          if (begin(point(event), event.pointerType, event.pointerId)) {
            active = event.pointerId;
            surface()!.focus({ preventScroll: true });
            if (event.isTrusted) {
              surface()!.setPointerCapture(event.pointerId);
            }
          }
        }}
        onPointerMove={(event) => {
          if (active === undefined && event.buttons === 0 && event.pointerType !== 'touch') {
            hover(armed() || event.altKey ? point(event) : undefined, event.pointerType);
          }
        }}
        onPointerLeave={() => hover(undefined)}
        onLostPointerCapture={(event) => {
          if (active === event.pointerId) {
            active = undefined;
            cancel(event.pointerId);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            cancel();
            dropCapture();
          } else if (event.key.startsWith('Arrow')) {
            event.preventDefault();
            keyboardPoint = {
              x: Math.max(
                0,
                Math.min(
                  bounds().width - 1,
                  keyboardPoint.x + (event.key === 'ArrowRight' ? 5 : event.key === 'ArrowLeft' ? -5 : 0)
                )
              ),
              y: Math.max(
                0,
                Math.min(
                  bounds().height - 1,
                  keyboardPoint.y + (event.key === 'ArrowDown' ? 5 : event.key === 'ArrowUp' ? -5 : 0)
                )
              )
            };
            hover(keyboardPoint, 'mouse');
          } else if (event.key === 'Enter') {
            event.preventDefault();
            if (begin(keyboardPoint, 'mouse', -1)) {
              void release(keyboardPoint, -1);
            }
          }
        }}
      >
        <GpuView class={styles.paint} state={() => scene} renderer={createPaperRenderer} />
        <Show when={view()}>
          <div
            data-part="loupe"
            class={styles.loupe}
            data-placement={placement().side}
            style={{
              left: `${placement().x}px`,
              top: `${placement().y}px`,
              width: `${diameter()}px`,
              height: `${diameter()}px`
            }}
          >
            <div
              data-part="sampled"
              class={styles.sampled}
              style={{ 'background-color': view()?.colour ?? 'transparent' }}
            />
            <div class={styles.previous} style={{ 'background-color': current() }} />
            <div data-part="magnifier" class={styles.hole}>
              <div class={styles.pixels} aria-hidden="true">
                <For each={Array.from({ length: 121 }, (_, i) => i)}>
                  {(i) => (
                    <i
                      style={{
                        background: samplePaper(
                          scene,
                          ((view()!.point.x + (i % 11) - 5) / bounds().width) * scene.width,
                          ((view()!.point.y + Math.floor(i / 11) - 5) / bounds().height) * scene.height
                        )
                      }}
                    />
                  )}
                </For>
              </div>
              <span data-part="marker" class={styles.marker} />
            </div>
          </div>
        </Show>
      </div>
      <div data-hint class={styles.caption} data-part="status" aria-live="polite">
        {status()}
      </div>
    </div>
  );
}

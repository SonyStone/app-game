import { makeEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createSignal, onCleanup, Show } from 'solid-js';
import { GpuView } from '../../src/gpu/GpuView';
import { createPaperRenderer, dabStroke } from '../../src/gpu/paper/paper';

import { createDragAdjust } from './createDragAdjust';
import styles from './Demo.module.css';

/** Canvas brush adjustment, with ordinary sliders for touch and keyboard access. */
export default function Demo() {
  const [size, setSize] = createSignal(32);
  const [opacity, setOpacity] = createSignal(0.65);
  const [cursor, setCursor] = createSignal<{ x: number; y: number }>();
  let canvas!: HTMLDivElement;
  const [surface, setSurface] = createSignal<HTMLDivElement>();
  const bounds = createElementSize(surface);
  let pointer: number | undefined;
  const { anchor, begin, move, end } = createDragAdjust({
    axes: { x: { value: size, min: 1, max: 256, step: 1 }, y: { value: opacity, min: 0.01, max: 1, step: 0.01 } },
    scale: { x: { kind: 'exponential', pixels: 120 }, y: { kind: 'linear', pixels: -250 } },
    onChange: ({ x, y }) => {
      setSize(x);
      setOpacity(y);
    }
  });
  const local = (event: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const finish = () => {
    if (pointer === undefined) {
      return;
    }

    const id = pointer;
    pointer = undefined;
    end(id);
    if (canvas.hasPointerCapture(id)) {
      canvas.releasePointerCapture(id);
    }
  };
  makeEventListener(window, 'blur', finish);
  // Dispose capture without signal writes. The headless state belongs to the same owner.
  onCleanup(() => {
    const id = pointer;
    pointer = undefined;
    if (id !== undefined && canvas.hasPointerCapture(id)) {
      canvas.releasePointerCapture(id);
    }
  });

  return (
    <div class={styles.root}>
      <div
        ref={(element) => {
          canvas = element;
          setSurface(element);
        }}
        data-part="canvas"
        class={styles.canvas}
        tabindex={0}
        role="group"
        aria-label="Brush canvas. Hold Control and Alt, then drag. Sliders below also adjust the brush."
        onPointerDown={(event) => {
          if (pointer !== undefined || event.button !== 0 || !event.altKey || !(event.ctrlKey || event.metaKey)) {
            return;
          }

          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          pointer = event.pointerId;
          if (event.isTrusted) {
            event.currentTarget.setPointerCapture(pointer);
          }
          begin(local(event), pointer);
          setCursor(undefined);
        }}
        onPointerMove={(event) => {
          if (pointer !== undefined) {
            move(local(event), event.pointerId);
          } else if (event.pointerType !== 'touch') {
            setCursor(local(event));
          }
        }}
        onPointerLeave={() => setCursor(undefined)}
        onPointerUp={(event) => {
          if (pointer === event.pointerId) {
            finish();
          }
        }}
        onPointerCancel={(event) => {
          if (pointer === event.pointerId) {
            finish();
          }
        }}
        onLostPointerCapture={(event) => {
          if (pointer === event.pointerId && !canvas.hasPointerCapture(event.pointerId)) {
            finish();
          }
        }}
      >
        <GpuView
          class={styles.paint}
          renderer={createPaperRenderer}
          state={() => ({
            width: bounds.width || 300,
            height: bounds.height || 240,
            dabs: [
              ...dabStroke(
                Array.from({ length: 80 }, (_, i) => ({
                  x: (0.1 + i / 100) * (bounds.width || 300),
                  y: (0.6 + Math.sin(i / 17) * 0.13) * (bounds.height || 240),
                  pressure: 0.3 + 0.65 * Math.sin((i / 80) * Math.PI)
                })),
                size(),
                [0.18, 0.32, 0.4],
                opacity() * 0.35
              ),
              ...dabStroke(
                [anchor() ?? { x: (bounds.width || 300) * 0.5, y: (bounds.height || 240) * 0.27 }],
                Math.min(160, size()),
                [0.18, 0.32, 0.4],
                opacity()
              )
            ]
          })}
        />
        <p data-hint class={styles.hint}>
          Ctrl + Alt + drag
          <br />↔ Size · ↕ Opacity
        </p>
        <Show when={cursor()}>
          {(point) => (
            <i
              data-part="cursor"
              class={styles.outline}
              style={{ left: `${point().x}px`, top: `${point().y}px`, width: `${size()}px`, height: `${size()}px` }}
            />
          )}
        </Show>
        <Show when={anchor()}>
          {(point) => (
            <div
              data-part="hud"
              class={styles.hud}
              style={{ left: `${point().x}px`, top: `${point().y}px` }}
              aria-hidden="true"
            >
              <i
                data-part="disc"
                class={styles.disc}
                style={{
                  width: `${Math.min(160, size())}px`,
                  height: `${Math.min(160, size())}px`,
                  background: 'transparent'
                }}
              />
              <i class={styles.cross} />
              <span class={styles.values}>
                {size()} px · {Math.round(opacity() * 100)}%
              </span>
            </div>
          )}
        </Show>
      </div>
      <footer data-hint class={styles.controls} data-part="controls">
        <label>
          Size{' '}
          <input
            aria-label="Brush size"
            type="range"
            min="1"
            max="256"
            value={size()}
            onInput={(event) => setSize(event.currentTarget.valueAsNumber)}
          />
        </label>
        <label>
          Opacity{' '}
          <input
            aria-label="Brush opacity"
            type="range"
            min="1"
            max="100"
            value={Math.round(opacity() * 100)}
            onInput={(event) => setOpacity(event.currentTarget.valueAsNumber / 100)}
          />
        </label>
      </footer>
    </div>
  );
}

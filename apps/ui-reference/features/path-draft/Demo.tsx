import { createElementSize } from '@solid-primitives/resize-observer';
import { For, Show, createSignal } from 'solid-js';
import type { DemoProps } from '../../src/library';
import { Ants } from '../marching-ants/Ants';
import { createPolygonDraft, type DraftPoint } from './createPolygonDraft';
import styles from './Demo.module.css';

/** Preview a closed polygon; commit a selection with marching ants or a filled shape object. */
export default function Demo(props: DemoProps) {
  const lasso = () => props.variant !== 'polygon-tool';
  const [surface, setSurface] = createSignal<SVGSVGElement>();
  const size = createElementSize(surface);
  const [shapes, setShapes] = createSignal<readonly (readonly DraftPoint[])[]>([]);
  const { points, cursor, preview, press, move, key, cancel, finish } = createPolygonDraft({
    toScreen: (point) => {
      const box = surface()!.getBoundingClientRect();
      return { x: (point.x * box.width) / 100, y: (point.y * box.height) / 100 };
    },
    onFinish: (shape) => setShapes((previous) => (lasso() ? [shape] : [...previous, shape]))
  });
  const coordinates = (event: PointerEvent) => {
    const box = surface()!.getBoundingClientRect();
    const screen = { x: event.clientX - box.left, y: event.clientY - box.top };
    return { screen, world: { x: (screen.x / box.width) * 100, y: (screen.y / box.height) * 100 } };
  };
  const path = (corners: readonly DraftPoint[]) => corners.map((point) => `${point.x},${point.y}`).join(' ');

  return (
    <div class={styles.root}>
      <header data-hint>
        <button
          onClick={() => {
            cancel();
            setShapes([]);
          }}
        >
          Clear
        </button>
      </header>
      <div class={styles.scene}>
        <svg
          ref={setSurface}
          class={styles.canvas}
          data-part="canvas"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          tabindex={0}
          role="application"
          aria-label="Polygon drawing area. Click corners; Enter finishes, Backspace removes a corner, Escape cancels."
          onPointerDown={(event) => {
            if (event.button === 2 && !lasso()) {
              event.preventDefault();
              finish();
              return;
            }

            if (event.button !== 0 || !event.isPrimary) {
              return;
            }

            event.preventDefault();
            surface()!.focus();
            const { world, screen } = coordinates(event);
            press(world, screen, performance.now(), lasso() && (event.ctrlKey || event.metaKey));
          }}
          onContextMenu={(event) => event.preventDefault()}
          onPointerMove={(event) => {
            if (event.isPrimary) {
              move(coordinates(event).world);
            }
          }}
          onKeyDown={(event) => {
            if (key(event.key)) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
        >
          <For each={shapes()}>
            {(shape) => (
              <Show
                when={lasso()}
                fallback={<polygon data-part="completed" class={styles.completed} points={path(shape)} />}
              >
                <Ants part="selection" d={`M ${path(shape)} Z`} />
              </Show>
            )}
          </For>
          <Show when={points().length > 1 && cursor()}>
            {(end) => (
              <>
                <polygon data-part="preview-fill" class={styles.previewFill} points={path(preview())} />
                <line
                  data-part="closing-edge"
                  class={styles.closing}
                  x1={end().x}
                  y1={end().y}
                  x2={points()[0]?.x}
                  y2={points()[0]?.y}
                />
              </>
            )}
          </Show>
          <polyline data-part="draft" class={styles.draft} points={path(points())} />
          <Show when={points().length > 0 && cursor()}>
            {(end) => (
              <line
                data-part="rubber-band"
                class={styles.rubber}
                x1={points().at(-1)?.x}
                y1={points().at(-1)?.y}
                x2={end().x}
                y2={end().y}
              />
            )}
          </Show>
          <For each={points()}>
            {(point, index) => (
              <ellipse
                data-part={index() === 0 ? 'first-corner' : 'corner'}
                class={styles.corner}
                cx={point.x}
                cy={point.y}
                rx={((index() === 0 ? 6 : 3) * 100) / (size.width ?? 100)}
                ry={((index() === 0 ? 6 : 3) * 100) / (size.height ?? 100)}
              />
            )}
          </For>
        </svg>
      </div>
      <footer data-hint data-part="hint" aria-live="polite">
        {points().length ? `${points().length} corners · Enter closes` : `${shapes().length} saved · Click to begin`}
        <span>Backspace undoes · Esc discards</span>
      </footer>
    </div>
  );
}

import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createSignal, onCleanup } from 'solid-js';
import { createDocumentRenderer, projectDocument } from '../../src/gpu/document/documentRenderer';
import { GpuView } from '../../src/gpu/GpuView';
import { createMinimap, type Point } from './createMinimap';
import styles from './Demo.module.css';

/** A rotated document camera with an always-visible, interactive overview. */
export default function Demo() {
  const [center, setCenter] = createSignal<Point>({ x: 600, y: 450 });
  const [rotated, setRotated] = createSignal(true);
  const [viewport, setViewport] = createSignal<HTMLDivElement>();
  const [overview, setOverview] = createSignal<HTMLButtonElement>();
  const size = createElementSize(viewport);
  const angle = () => (rotated() ? Math.PI / 6 : 0);
  const zoom = () => Math.max(0.25, Math.min(size.width ?? 240, size.height ?? 240) / 430);
  const corners = () => {
    const halfWidth = (size.width ?? 240) / zoom() / 2;
    const halfHeight = (size.height ?? 240) / zoom() / 2;
    return [
      [-halfWidth, -halfHeight],
      [halfWidth, -halfHeight],
      [halfWidth, halfHeight],
      [-halfWidth, halfHeight]
    ].map(([x = 0, y = 0]) => projectDocument({ x, y }, { ...center(), scale: 1, rotation: angle() }));
  };
  const { transform, marker, begin, move, end, cancel, reset, centerOn } = createMinimap({
    bounds: () => ({ left: 0, right: 1200, bottom: 0, top: 900 }),
    corners,
    size: () => ({ width: 120, height: 90 }),
    onCenter: setCenter
  });
  const local = (event: PointerEvent) => {
    const rect = overview()!.getBoundingClientRect();
    return { x: ((event.clientX - rect.left) * 120) / rect.width, y: ((event.clientY - rect.top) * 90) / rect.height };
  };
  createEventListener(window, 'pointermove', (event) => {
    if (overview()) {
      move(event.pointerId, local(event));
    }
  });
  createEventListener(window, ['pointerup', 'pointercancel'], (event) => end(event.pointerId));
  createEventListener(window, 'blur', cancel);
  onCleanup(cancel);

  return (
    <div class={styles.root}>
      <div class={styles.toolbar}>
        <button
          aria-label="Toggle 30 degree rotation"
          data-part="rotation"
          aria-pressed={rotated() ? 'true' : 'false'}
          onClick={() => setRotated((value) => !value)}
        >
          ↻
        </button>
      </div>
      <div class={styles.viewport} ref={setViewport} data-part="viewport">
        <div class={styles.scene} data-part="document">
          <GpuView
            class={styles.gpu}
            renderer={createDocumentRenderer}
            state={() => {
              const offset = projectDocument(center(), { x: 0, y: 0, scale: zoom(), rotation: -angle() });
              return {
                x: -offset.x,
                y: -offset.y,
                scale: zoom(),
                rotation: -angle(),
                centered: true,
                pages: [{ x: 0, y: 0, width: 1200, height: 900 }]
              };
            }}
          />
        </div>
        <div class={styles.crosshair} aria-hidden="true">
          +
        </div>
        <div class={styles.navigator}>
          <button
            class={styles.overview}
            ref={setOverview}
            data-part="overview"
            aria-label="Document navigator. Arrows pan; Enter or Space centers document."
            onPointerDown={(event) => {
              if (event.button !== 0) {
                return;
              }
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.focus({ preventScroll: true });
              begin(
                event.pointerId,
                local(event),
                event.target instanceof Element && event.target.getAttribute('data-part') === 'marker'
              );
            }}
            onClick={(event) => {
              if (event.detail === 0) {
                reset();
              }
            }}
            onKeyDown={(event) => {
              const delta: Record<string, Point> = {
                ArrowLeft: { x: -60, y: 0 },
                ArrowRight: { x: 60, y: 0 },
                ArrowUp: { x: 0, y: -60 },
                ArrowDown: { x: 0, y: 60 }
              };
              const step = delta[event.key];
              if (step) {
                event.preventDefault();
                centerOn({ x: center().x + step.x, y: center().y + step.y });
              }
              if (event.key === 'Escape') {
                cancel();
              }
            }}
          >
            <GpuView
              class={styles.gpu}
              renderer={createDocumentRenderer}
              state={() => ({
                x: transform().x,
                y: transform().y,
                scale: transform().scaleX,
                rotation: 0,
                pages: [{ x: 0, y: 0, width: 1200, height: 900 }]
              })}
            />
            <svg viewBox="0 0 120 90" aria-hidden="true">
              <polygon
                data-part="marker"
                points={marker()
                  .map((p) => `${p.x},${p.y}`)
                  .join(' ')}
                class={styles.marker}
              />
            </svg>
          </button>
        </div>
      </div>
      <p data-hint class={styles.hint}>
        Drag the marker · Click to jump · Arrows to pan
      </p>
    </div>
  );
}

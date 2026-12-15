import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createSignal, For, onSettled, Show } from 'solid-js';
import { GpuView } from '../../src/gpu/GpuView';
import { createTokenSceneRenderer, sceneObstacle, sceneToken } from '../../src/gpu/arena/renderer';

import styles from './Demo.module.css';
import { placeMarker } from './placeMarker';

/** A pannable map whose objectives stay visible at the screen edge until their world points enter the view. */
export default function Demo() {
  const [element, setElement] = createSignal<HTMLDivElement>();
  const size = createElementSize(element);
  const [pan, setPan] = createSignal({ x: 0, y: 0 });
  const [now, setNow] = createSignal(0);
  const [until, setUntil] = createSignal(Infinity);
  let drag: { id: number; x: number; y: number } | undefined;
  const screen = () => ({ width: size.width ?? 240, height: size.height ?? 240 });
  const project = (target: (typeof targets)[number]) => ({
    x: target.x * screen().width + pan().x,
    y: target.y * screen().height + pan().y
  });
  const placement = (target: (typeof targets)[number]) =>
    placeMarker({ worldToScreen: () => project(target), screen: screen(), now: now(), until: until() });
  const reset = () => {
    setPan({ x: 0, y: 0 });
    setUntil(Infinity);
  };

  createEventListener(
    () => window,
    'pointermove',
    (event) => {
      if (!drag || drag.id !== event.pointerId) {
        return;
      }

      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      drag.x = event.clientX;
      drag.y = event.clientY;
      setPan((point) => ({ x: point.x + dx, y: point.y + dy }));
    }
  );
  createEventListener(
    () => window,
    ['pointerup', 'pointercancel'],
    (event) => {
      if (drag?.id === event.pointerId) {
        drag = undefined;
      }
    }
  );
  onSettled(() => {
    const timer = setInterval(() => setNow(performance.now() / 1000), 40);
    return () => {
      clearInterval(timer);
      drag = undefined;
    };
  });

  return (
    <div class={styles.root}>
      <div
        ref={setElement}
        data-part="map"
        class={styles.map}
        style={{ 'background-position': `${pan().x}px ${pan().y}px` }}
        tabindex={0}
        role="region"
        aria-label="Objective map. Drag to pan, or use arrow keys. Home resets the view."
        onPointerDown={(event) => {
          if (event.button !== 0 || drag) {
            return;
          }

          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
        }}
        onKeyDown={(event) => {
          const delta = { ArrowLeft: [-30, 0], ArrowRight: [30, 0], ArrowUp: [0, -30], ArrowDown: [0, 30] }[event.key];
          if (delta) {
            event.preventDefault();
            setPan((point) => ({ x: point.x + delta[0]!, y: point.y + delta[1]! }));
          }

          if (event.key === 'Home') {
            event.preventDefault();
            reset();
          }
        }}
      >
        <GpuView
          class={styles.gpu}
          renderer={createTokenSceneRenderer}
          state={() => ({
            x: (-pan().x / screen().width) * 100,
            y: (-pan().y / screen().height) * 100,
            width: 100,
            height: 100,
            shapes: [
              ...sceneObstacle(25, 28, 20, 9),
              ...sceneObstacle(75, 62, 12, 30),
              ...sceneObstacle(110, 15, 35, 9),
              ...sceneObstacle(-28, 85, 12, 30),
              ...sceneToken(51, 45, 12, -0.4),
              ...sceneToken(115, 35, 10, 2.3, true)
            ]
          })}
        />
        <div class={styles.overlay} data-part="overlay" aria-hidden="true">
          <For each={targets}>
            {(target) => (
              <>
                <span
                  class={styles.target}
                  data-part="target"
                  style={{ left: `${project(target).x}px`, top: `${project(target).y}px` }}
                />
                <span
                  class={styles.marker}
                  data-part="marker"
                  data-edge={placement(target).edge !== undefined ? 'true' : 'false'}
                  style={{
                    left: `${placement(target).x}px`,
                    top: `${placement(target).y}px`,
                    opacity: placement(target).opacity
                  }}
                >
                  {target.icon}
                  <Show when={placement(target).edge !== undefined}>
                    <span
                      class={styles.arrow}
                      data-part="arrow"
                      style={{ transform: `rotate(${placement(target).edge ?? 0}rad) translateX(20px)` }}
                    >
                      ▸
                    </span>
                  </Show>
                </span>
              </>
            )}
          </For>
        </div>
        <span data-hint class={styles.hint}>
          Drag map · arrow keys
        </span>
      </div>
      <div class={styles.controls}>
        <span data-hint>Objectives</span>
        <button aria-label="Fade markers" data-part="expire" onClick={() => setUntil(performance.now() / 1000 + 1.2)}>
          ◴
        </button>
        <button data-hint data-part="reset" onClick={reset}>
          Reset
        </button>
      </div>
    </div>
  );
}

const targets = [
  { icon: '◆', x: 1.15, y: 0.35 },
  { icon: '●', x: 0.42, y: 0.6 },
  { icon: '✦', x: -0.4, y: 1.2 }
];

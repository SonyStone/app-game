import { makeEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createEffect, createSignal, For } from 'solid-js';
import { GpuView } from '../../src/gpu/GpuView';
import { createTokenSceneRenderer, sceneObstacle, sceneToken } from '../../src/gpu/arena/renderer';

import styles from './Awareness.module.css';
import { advanceSuspicion, awarenessHud, insideViewCone, worldToScreen, type Point } from './createAwarenessHud';

/** A top-down stealth scene with world-anchored eyes and a viewport-wide warning. */
export default function Demo() {
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const size = createElementSize(root);
  const [player, setPlayer] = createSignal<Point>({ x: 15, y: 82 });
  const [suspicion, setSuspicion] = createSignal([0, 0]);
  const [pan, setPan] = createSignal(false);
  const camera = () => ({ x: pan() ? 8 : 0, y: 0, width: 100, height: 100 });
  const viewport = () => ({ width: size.width ?? 240, height: size.height ?? 240 });
  const watchers = [
    { x: 25, y: 42, angle: 0, range: 43, halfAngle: Math.PI / 5 },
    { x: 78, y: 70, angle: Math.PI, range: 36, halfAngle: Math.PI / 5 }
  ];
  const hud = () =>
    awarenessHud(watchers.map((_, index) => ({ suspicion: suspicion()[index], sees: suspicion()[index] >= 1 })));
  const status = () => (hud().seenCount > 0 ? 'Spotted' : hud().suspicion > 0.02 ? 'Suspected' : 'Hidden');
  const screen = (point: Point, offset?: Point) => worldToScreen(point, camera(), viewport(), offset);
  let pointer: number | undefined;

  let currentSuspicion = [0, 0];
  createEffect(
    () => player(),
    (at) => {
      let frame = 0;
      let previous = performance.now();
      const tick = (now: number) => {
        const seconds = Math.min(0.05, (now - previous) / 1000);
        previous = now;
        const next = currentSuspicion.map((value, index) =>
          advanceSuspicion(value, insideViewCone(at, watchers[index]), seconds)
        );
        const moving = next.some((value, index) => value !== currentSuspicion[index]);
        if (moving) {
          currentSuspicion = next;
          setSuspicion(next);
          frame = requestAnimationFrame(tick);
        }
      };
      frame = requestAnimationFrame(tick);
      return () => {
        cancelAnimationFrame(frame);
      };
    }
  );

  makeEventListener(window, 'pointermove', (event) => {
    if (event.pointerId !== pointer) {
      return;
    }
    const rect = root()!.getBoundingClientRect();
    setPlayer({
      x: Math.max(5, Math.min(95, ((event.clientX - rect.left) / rect.width) * 100 + camera().x)),
      y: Math.max(18, Math.min(88, ((event.clientY - rect.top) / rect.height) * 100))
    });
  });
  const release = (event: PointerEvent) => {
    if (event.pointerId === pointer) {
      pointer = undefined;
    }
  };
  makeEventListener(window, 'pointerup', release);
  makeEventListener(window, 'pointercancel', release);
  makeEventListener(window, 'blur', () => {
    pointer = undefined;
  });

  return (
    <div ref={setRoot} class={styles.root} data-part="scene">
      <GpuView
        class={styles.world}
        renderer={createTokenSceneRenderer}
        state={() => ({
          ...camera(),
          shapes: [
            ...sceneObstacle(18.5, 23, 17, 10),
            ...sceneObstacle(84, 22, 12, 18),
            ...watchers.flatMap((watcher) => sceneToken(watcher.x, watcher.y, 10, watcher.angle, true)),
            ...sceneToken(player().x, player().y, 9, -Math.PI / 2)
          ]
        })}
      />
      <svg class={styles.world} viewBox={`${camera().x} 0 100 100`} preserveAspectRatio="none" aria-hidden="true">
        <For each={watchers}>
          {(watcher) => (
            <g>
              <path
                data-part="cone"
                d={conePath(watcher)}
                fill="#b7b7b7"
                fill-opacity="0.28"
                stroke="#aaa"
                stroke-width="0.4"
                stroke-dasharray="2 2"
              />
            </g>
          )}
        </For>
      </svg>
      <div class={styles.readout}>
        <span data-hint data-part="status" role="status" aria-live="polite">
          {status()}
        </span>
        <div
          data-part="suspicion-bar"
          class={styles.bar}
          role="meter"
          aria-label="Highest watcher suspicion"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(hud().barPercent)}
        >
          <i style={{ width: `${hud().barPercent}%` }} />
        </div>
      </div>
      <For each={watchers}>
        {(watcher, index) => (
          <svg
            data-part="eye"
            class={styles.eye}
            width="30"
            height="18"
            viewBox="-15 -9 30 18"
            aria-hidden="true"
            style={{
              left: `${screen(watcher, { x: -15, y: -30 }).x}px`,
              top: `${screen(watcher, { x: -15, y: -30 }).y}px`,
              visibility: hud().eyes[index()].visible ? 'visible' : 'hidden'
            }}
          >
            <path d="M -13 0 Q 0 -11 13 0 Q 0 11 -13 0 Z" fill="#f4f4f4" stroke="#444" stroke-width="1.6" />
            <circle
              r="4.5"
              fill={hud().eyes[index()].state === 'seen' ? '#c9362b' : '#666'}
              opacity={hud().eyes[index()].opacity}
            />
          </svg>
        )}
      </For>
      <button
        data-part="player"
        class={styles.player}
        aria-label="Player. Drag or use arrow keys to move"
        style={{ left: `${screen(player()).x}px`, top: `${screen(player()).y}px` }}
        onPointerDown={(event) => {
          if (pointer !== undefined || event.button !== 0) {
            return;
          }
          event.preventDefault();
          event.currentTarget.focus();
          pointer = event.pointerId;
        }}
        onKeyDown={(event) => {
          const delta: Record<string, Point> = {
            ArrowLeft: { x: -3, y: 0 },
            ArrowRight: { x: 3, y: 0 },
            ArrowUp: { x: 0, y: -3 },
            ArrowDown: { x: 0, y: 3 }
          };
          const step = delta[event.key];
          if (step) {
            event.preventDefault();
            setPlayer((point) => ({
              x: Math.max(5, Math.min(95, point.x + step.x)),
              y: Math.max(18, Math.min(88, point.y + step.y))
            }));
          }
        }}
      ></button>
      <div class={styles.footer}>
        <span data-hint>Drag player · arrow keys</span>
        <button
          aria-label="Pan camera"
          data-part="camera"
          aria-pressed={pan() ? 'true' : 'false'}
          onClick={() => setPan((value) => !value)}
        >
          ↔
        </button>
      </div>
      <div data-part="rim" class={styles.rim} aria-hidden="true" style={{ opacity: hud().rimOpacity }} />
    </div>
  );
}

function conePath(watcher: Point & { angle: number; range: number; halfAngle: number }) {
  const start = watcher.angle - watcher.halfAngle;
  const end = watcher.angle + watcher.halfAngle;
  return `M ${watcher.x} ${watcher.y} L ${watcher.x + Math.cos(start) * watcher.range} ${watcher.y + Math.sin(start) * watcher.range} A ${watcher.range} ${watcher.range} 0 0 1 ${watcher.x + Math.cos(end) * watcher.range} ${watcher.y + Math.sin(end) * watcher.range} Z`;
}

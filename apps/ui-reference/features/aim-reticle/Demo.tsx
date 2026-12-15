import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createSignal, For, onCleanup, Show } from 'solid-js';
import { createTokenSceneRenderer, sceneObstacle, sceneToken } from '../../src/gpu/arena/renderer';
import { GpuView } from '../../src/gpu/GpuView';
import { createReticle } from './createReticle';
import styles from './Demo.module.css';
import { forecastLine, type Wall } from './forecastLine';

/** A pointer-driven sight over a small, fixed-coordinate training field. */
export default function Demo() {
  const [field, setField] = createSignal<HTMLDivElement>();
  const [marker, setMarker] = createSignal<HTMLDivElement>();
  const [menu, setMenu] = createSignal(false);
  const [charge, setCharge] = createSignal(0);
  const { position, visible } = createReticle({ target: field, marker, active: () => !menu() });
  const size = createElementSize(field);
  // The 400 × 300 field keeps its proportions in any box: it is centred and the ground extends past it.
  const view = () => {
    const width = size.width || 400;
    const height = size.height || 300;
    const scale = Math.min(width / 400, height / 300);
    return {
      x: (400 - width / scale) / 2,
      y: (300 - height / scale) / 2,
      width: width / scale,
      height: height / scale,
      scale
    };
  };
  let held: number | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
    held = undefined;
    setCharge(0);
  };
  const start = (event: PointerEvent) => {
    if (event.pointerType === 'touch' || event.button !== 0 || menu() || held !== undefined) {
      return;
    }

    held = event.pointerId;
    const started = performance.now();
    timer = setInterval(() => setCharge(Math.min(1, (performance.now() - started) / 1000)), 16);
  };
  createEventListener(window, ['pointerup', 'pointercancel'], (event) => {
    if (held === event.pointerId) {
      stop();
    }
  });
  createEventListener(window, 'blur', stop);
  onCleanup(() => clearInterval(timer));
  const aim = () => {
    const at = position();
    const { x, y, scale } = view();
    return at ? { x: x + at.x / scale, y: y + at.y / scale } : origin;
  };
  const shot = () => forecastLine({ origin, aim: aim(), reach: 330, walls, target });
  const toggleMenu = () => {
    stop();
    setMenu((value) => !value);
  };

  return (
    <div class={styles.root}>
      <header class={styles.toolbar}>
        <span data-hint>Aim · hold to charge</span>
        <button
          aria-label="Pause aiming"
          data-part="menu-toggle"
          aria-expanded={menu() ? 'true' : 'false'}
          onClick={toggleMenu}
        >
          ⏸
        </button>
      </header>
      <div
        ref={setField}
        class={styles.field}
        data-part="playfield"
        tabindex={0}
        aria-label="Training field. Move mouse or pen to aim; hold to charge. Escape toggles the menu. Touch does not aim."
        onPointerDown={start}
        onPointerLeave={stop}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            toggleMenu();
          }
        }}
      >
        <GpuView
          class={styles.gpu}
          renderer={createTokenSceneRenderer}
          state={() => ({
            x: view().x,
            y: view().y,
            width: view().width,
            height: view().height,
            shapes: [
              ...sceneObstacle(205, 222.5, 12, 85),
              ...sceneObstacle(145, 75, 100, 12),
              ...sceneToken(origin.x, origin.y, 34, Math.atan2(aim().y - origin.y, aim().x - origin.x)),
              { x: target.x, y: target.y, width: 36, height: 36, radius: 18, color: [0.79, 0.28, 0.23] as const }
            ]
          })}
        />
        <svg
          viewBox={`${view().x} ${view().y} ${view().width} ${view().height}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <For each={walls}>
            {(wall) => (
              <line
                data-part="wall"
                class={styles.wall}
                x1={wall.from.x}
                y1={wall.from.y}
                x2={wall.to.x}
                y2={wall.to.y}
              />
            )}
          </For>
          <rect data-part="origin" x="48" y="212" width="34" height="26" fill="transparent" />
          <circle data-part="target" cx={target.x} cy={target.y} r={target.radius} fill="transparent" />
          <Show when={visible()}>
            <g data-part="forecast" class={styles.forecast} data-verdict={shot().verdict}>
              <line x1={origin.x} y1={origin.y} x2={shot().end.x} y2={shot().end.y} />
              <line class={styles.beyond} x1={shot().end.x} y1={shot().end.y} x2={aim().x} y2={aim().y} />
              <Show when={shot().tick}>
                {(tick) => (
                  <line
                    data-part="wall-tick"
                    x1={tick().from.x}
                    y1={tick().from.y}
                    x2={tick().to.x}
                    y2={tick().to.y}
                    stroke-width="4"
                  />
                )}
              </Show>
            </g>
          </Show>
        </svg>
        <div
          ref={setMarker}
          data-part="reticle"
          class={styles.reticle}
          data-verdict={shot().verdict}
          style={{ display: visible() ? 'block' : 'none', opacity: shot().outOfRange ? '0.35' : '1' }}
        >
          <svg viewBox="-22 -22 44 44">
            <path d="M -15 0 H -6 M 6 0 H 15 M 0 -15 V -6 M 0 6 V 15" />
            <circle r="2" />
            <circle
              data-part="charge-ring"
              class={styles.charge}
              r="19"
              pathLength="100"
              stroke-dasharray={`${charge() * 100} 100`}
              transform="rotate(-90)"
            />
          </svg>
        </div>
        <Show when={menu()}>
          <div class={styles.menu} data-part="menu" role="group" aria-label="Training paused">
            <strong aria-label="Paused">Ⅱ</strong>
            <span data-hint>Normal cursor restored</span>
            <button aria-label="Resume aiming" onClick={toggleMenu}>
              ▶
            </button>
          </div>
        </Show>
      </div>
      <footer data-hint data-part="status" class={styles.status}>
        {menu()
          ? 'Paused · cursor restored'
          : visible()
            ? `${shot().verdict} · ${Math.round(charge() * 100)}% charge${shot().outOfRange ? ' · beyond reach' : ''}`
            : 'Mouse / pen aim · touch leaves sight alone'}
      </footer>
    </div>
  );
}

const origin = { x: 65, y: 225 };
const target = { x: 325, y: 75, radius: 18 };
const walls: Wall[] = [
  { from: { x: 205, y: 180 }, to: { x: 205, y: 265 } },
  { from: { x: 95, y: 75 }, to: { x: 195, y: 75 } }
];

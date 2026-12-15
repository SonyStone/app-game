import { For, Show, createSignal } from 'solid-js';
import { createRewind } from './createRewind';
import styles from './Demo.module.css';

/** History strip and touch ring, with ordinary buttons for mouse, pen and keyboard. */
export default function Demo() {
  const [index, setIndex] = createSignal(6);
  const [surface, setSurface] = createSignal<HTMLDivElement>();
  const { dial } = createRewind({
    element: surface,
    center: () => {
      const box = surface()!.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    },
    index,
    max: () => 8,
    onChange: setIndex
  });
  const radius = () => ((dial()?.radius ?? 0) * 200) / surface()!.getBoundingClientRect().width;
  const arc = () => {
    const current = dial();
    if (!current || Math.abs(current.turned) < 0.01) {
      return '';
    }

    const sweep = Math.max(-2 * Math.PI + 0.01, Math.min(2 * Math.PI - 0.01, current.turned));
    const r = radius();
    const end = current.start + sweep;
    return `M${Math.cos(current.start) * r} ${Math.sin(current.start) * r} A${r} ${r} 0 ${Math.abs(sweep) > Math.PI ? 1 : 0} ${sweep > 0 ? 1 : 0} ${Math.cos(end) * r} ${Math.sin(end) * r}`;
  };

  return (
    <div class={styles.root}>
      <output data-part="counter" data-hint aria-live="polite">
        State {index()} / 8
      </output>
      <div class={styles.history} data-part="history" aria-hidden="true">
        <For each={Array.from({ length: 9 }, (_, i) => i)}>
          {(state) => (
            <i data-current={state === index() ? '' : undefined} data-future={state > index() ? '' : undefined} />
          )}
        </For>
      </div>
      <div class={styles.surface} data-part="dial" ref={setSurface}>
        <span class={styles.guide} aria-hidden="true" />
        <span class={styles.pebble} data-part="pebble" aria-hidden="true">
          {dial()?.steps ?? '↶'}
        </span>
        <Show when={dial()}>
          <svg viewBox="-100 -100 200 200" class={styles.ring} data-part="ring" aria-hidden="true">
            <circle r={radius()} />
            <g data-part="ticks">
              <For each={Array.from({ length: 15 }, (_, i) => i)}>
                {(i) => {
                  const angle = () => (dial()?.start ?? 0) + i * ((24 * Math.PI) / 180);
                  return (
                    <line
                      x1={Math.cos(angle()) * (radius() - 5)}
                      y1={Math.sin(angle()) * (radius() - 5)}
                      x2={Math.cos(angle()) * (radius() + 5)}
                      y2={Math.sin(angle()) * (radius() + 5)}
                    />
                  );
                }}
              </For>
            </g>
            <path data-part="arc" d={arc()} />
          </svg>
        </Show>
      </div>
      <nav data-part="controls" aria-label="History">
        <button aria-label="Undo" onClick={() => setIndex((n) => Math.max(0, n - 1))} disabled={index() === 0}>
          ↶
        </button>
        <button data-part="reset" data-hint onClick={() => setIndex(6)}>
          Reset
        </button>
        <button aria-label="Redo" onClick={() => setIndex((n) => Math.min(8, n + 1))} disabled={index() === 8}>
          ↷
        </button>
      </nav>
      <small data-hint>Circle with one finger · ↶ Undo · Redo ↷</small>
    </div>
  );
}

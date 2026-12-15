import { createSignal, For } from 'solid-js';
import { WireLabel } from '../../src/wire/Wire';
import { createSwipeRow } from './createSwipeRow';
import styles from './Demo.module.css';

/** Layer rows share one revealed id, with explicit actions for keyboard users. */
export default function Demo() {
  const [revealed, reveal] = createSignal<string>();
  const [rows, setRows] = createSignal(['Ink', 'Shadows', 'Highlights', 'Sketch', 'Texture', 'Paper']);
  const [message, setMessage] = createSignal('Swipe left for actions');
  let list!: HTMLDivElement;

  return (
    <section
      class={styles.demo}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && revealed() !== undefined) {
          const focused = document.activeElement;
          if (focused instanceof HTMLElement && focused.closest('[data-part="actions"]')) {
            focused.closest('[data-part="row"]')?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.focus();
          }
          reveal(undefined);
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <div
        ref={(element) => {
          list = element;
        }}
        class={styles.list}
        data-part="list"
        tabindex={-1}
        aria-label="Layers"
      >
        <For each={rows()}>
          {(name) => {
            let actions!: HTMLDivElement;
            let trigger!: HTMLButtonElement;
            const row = createSwipeRow({
              id: name,
              list: () => list,
              revealed,
              reveal,
              actionsWidth: () => actions.getBoundingClientRect().width,
              onReorder: (dy) =>
                setRows((current) => {
                  const next = [...current];
                  const index = next.indexOf(name);
                  const target = Math.max(0, Math.min(next.length - 1, index + Math.round(dy / 56)));
                  next.splice(index, 1);
                  next.splice(target, 0, name);
                  return next;
                })
            });
            const act = (action: string) => {
              setMessage(`${action}: ${name}`);
              row.close();
              trigger.focus({ preventScroll: true });
              if (action === 'Delete') {
                setRows((current) => current.filter((item) => item !== name));
                list.focus();
              }
            };

            return (
              <div class={styles.row} data-part="row">
                <div
                  ref={(element) => {
                    actions = element;
                  }}
                  class={styles.actions}
                  data-part="actions"
                  inert={!row.open()}
                >
                  <button aria-label={`Lock ${name}`} onClick={() => act('Lock')}>
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.8"
                      aria-hidden="true"
                    >
                      <rect x="5" y="10" width="14" height="11" rx="2" />
                      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
                    </svg>
                  </button>
                  <button aria-label={`Delete ${name}`} onClick={() => act('Delete')}>
                    ×
                  </button>
                </div>
                <div
                  {...row.props}
                  class={styles.foreground}
                  data-part="foreground"
                  data-dragging={row.dragging() ? '' : undefined}
                  style={{ transform: `translateX(${row.offset()}px)` }}
                >
                  <input type="checkbox" checked aria-label={`Show ${name}`} data-part="visibility" />
                  <label class={styles.label} data-part="label">
                    <WireLabel width="40%" />
                    <WireLabel width="60%" />
                  </label>
                  <button
                    ref={(element) => {
                      trigger = element;
                    }}
                    class={styles.more}
                    aria-label={`Actions for ${name}`}
                    aria-expanded={row.open() ? 'true' : 'false'}
                    onClick={() => (row.open() ? row.close() : row.reveal())}
                  >
                    ···
                  </button>
                  <span class={styles.grip} data-swipe-grip data-part="grip" aria-hidden="true">
                    ⠿
                  </span>
                </div>
              </div>
            );
          }}
        </For>
      </div>
      <footer data-hint class={styles.footer} role="status">
        {message()}
      </footer>
    </section>
  );
}

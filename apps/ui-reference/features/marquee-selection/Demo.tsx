import { createSignal, For, Show } from 'solid-js';
import { WireLabel } from '../../src/wire/Wire';
import { combineMarqueeSelection, createMarquee } from './createMarquee';
import styles from './Demo.module.css';

/** Model-based list hit testing works even when a virtual renderer omits rows. */
export default function MarqueeDemo() {
  const [element, setElement] = createSignal<HTMLDivElement>();
  const [selected, setSelected] = createSignal<ReadonlySet<number>>(new Set<number>());
  const rows = Array.from({ length: 32 }, (_, index) => index);
  const marquee = createMarquee<number>({
    element,
    selection: selected,
    onSelection: setSelected,
    hitTest: (rect) => rows.filter((index) => index * 36 + 36 >= rect.y && index * 36 < rect.y + rect.height),
    canStart: (event) => event.target instanceof Element && !event.target.closest('button')
  });

  return (
    <div class={styles.root}>
      <header data-hint class={styles.header}>
        <button
          data-hint
          data-part="reset"
          onClick={() => {
            setSelected(new Set<number>());
            element()?.scrollTo(0, 0);
          }}
        >
          Reset
        </button>
      </header>
      <div data-hint class={styles.hint}>
        Drag the gutter · Shift adds · Cmd/Ctrl toggles
      </div>
      <div
        ref={setElement}
        class={styles.viewport}
        data-part="viewport"
        tabindex={0}
        aria-label="Assets. Drag the empty gutter to select; Tab to an asset and press Space. Escape cancels a box."
        onPointerDown={marquee.onPointerDown}
      >
        <div class={styles.content}>
          <div class={styles.gutter} data-part="gutter" aria-hidden="true" />
          <For each={rows}>
            {(index) => (
              <button
                class={styles.row}
                data-part="row"
                aria-label={`Asset ${index + 1}`}
                aria-pressed={selected().has(index) ? 'true' : 'false'}
                onClick={(event) =>
                  setSelected(
                    combineMarqueeSelection(selected(), [index], {
                      shiftKey: event.shiftKey,
                      ctrlKey: event.ctrlKey || event.detail === 0,
                      metaKey: event.metaKey
                    })
                  )
                }
              >
                <span class={styles.icon} aria-hidden="true" />
                <WireLabel width={`${36 + (index % 4) * 7}%`} />
                <WireLabel width="18%" />
              </button>
            )}
          </For>
          <Show when={marquee.rect()}>
            {(rect) => (
              <div
                class={styles.marquee}
                data-part="marquee"
                style={{
                  left: `${rect().x}px`,
                  top: `${rect().y}px`,
                  width: `${rect().width}px`,
                  height: `${rect().height}px`
                }}
              />
            )}
          </Show>
        </div>
      </div>
      <footer data-hint class={styles.footer} data-part="status" role="status">
        {selected().size} selected · Touch scrolls · Esc restores
      </footer>
    </div>
  );
}

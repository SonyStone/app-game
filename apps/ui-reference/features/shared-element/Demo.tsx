import { For, createSignal, createUniqueId } from 'solid-js';
import { WireLabel, WirePage } from '../../src/wire/Wire';
import { createMorph } from './createMorph';
import styles from './Demo.module.css';

/** A local tile-to-panel morph, safe to play beside other gallery previews. */
export default function SharedElementDemo() {
  let panel!: HTMLElement;
  let grid!: HTMLDivElement;
  let content!: HTMLDivElement;
  let closeButton!: HTMLButtonElement;
  const [title, setTitle] = createSignal('Sketches');
  const panelId = createUniqueId();
  const { open, visible, expand, close } = createMorph({
    panel: () => panel,
    background: () => grid,
    content: () => content,
    focusTarget: () => closeButton
  });

  return (
    <div
      class={styles.root}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open()) {
          event.stopPropagation();
          close();
        }
      }}
    >
      <div
        class={styles.grid}
        ref={(element) => {
          grid = element;
        }}
        data-part="grid"
        inert={open()}
      >
        <For each={['Sketches', 'Notes', 'Studies', 'Archive']}>
          {(name) => (
            <button
              class={styles.tile}
              data-part="tile"
              type="button"
              aria-label={name}
              aria-controls={panelId}
              aria-expanded={open() && title() === name ? 'true' : 'false'}
              onClick={(event) => {
                setTitle(name);
                expand(event.currentTarget);
              }}
            >
              <span class={styles.miniatures} aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
              </span>
              <WireLabel width="55%" />
            </button>
          )}
        </For>
      </div>
      <section
        ref={(element) => {
          panel = element;
        }}
        id={panelId}
        class={styles.panel}
        data-part="panel"
        data-visible={visible() ? '' : undefined}
        inert={!open()}
        aria-label={`${title()} folder`}
      >
        <header class={styles.header}>
          <WireLabel width="30%" />
          <button
            ref={(element) => {
              closeButton = element;
            }}
            class={styles.close}
            type="button"
            data-part="close"
            aria-label="Close folder"
            onClick={close}
          >
            ×
          </button>
        </header>
        <div
          ref={(element) => {
            content = element;
          }}
          class={styles.content}
          data-part="content"
        >
          <WireLabel width="45%" />
          <WirePage lines={3} cards={2} />
        </div>
      </section>
    </div>
  );
}

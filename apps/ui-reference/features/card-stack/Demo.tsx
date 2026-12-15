import { createCardStack } from '@app-game/card-stack';
import { For } from 'solid-js';
import { WirePage } from '../../src/wire/Wire';
import styles from './Demo.module.css';

/**
 * The card stack from `@app-game/card-stack` in a wireframe skin: five grey folders, back to front, one of them dark
 * so its trip through the deck is easy to follow. It binds `createCardStack`'s part props to its own markup, as the
 * `CardStack` component does, so that it can mark the parts with `data-part`.
 *
 * Every tab, number and label is marked, in item order, so a story can pick the same folder with `nth` wherever the
 * deck has moved it. Only the open folder is marked `folder` and its sheet `sheet`: the page numbers the first marked
 * element, and the sheets of the folders behind lie hidden under the ones in front.
 */
export default function CardStackDemo() {
  const stack = createCardStack({ items: folders, tabWidth: 30, tabHeight: 6 });
  const isOpen = (folder: Folder) => stack.activeId() === folder.id;

  return (
    <div class={styles.root}>
      <div {...stack.rootProps()} class={[stack.rootProps().class, styles.deck]} data-part="deck">
        <div {...stack.listProps()} aria-label="Folders" />
        <For each={folders}>
          {(folder) => (
            <div
              {...stack.cardProps(folder)}
              class={[stack.cardProps(folder).class, styles.card, folder.dark && styles.dark]}
              style={{ '--tabs-surface': folder.surface, ...stack.cardProps(folder).style }}
              data-part={isOpen(folder) ? 'folder' : undefined}
            >
              <button
                {...stack.triggerProps(folder)}
                class={[stack.triggerProps(folder).class, styles.trigger]}
                aria-label={`Folder ${folder.number}`}
              >
                <span class={styles.tab} data-part="tab">
                  <span class={styles.badge} data-part="number">
                    {folder.number}
                  </span>
                  <span class={styles.tabLabel} style={{ width: folder.label }} data-part="label" aria-hidden="true" />
                </span>
              </button>
              <section
                {...stack.panelProps(folder)}
                class={[stack.panelProps(folder).class, styles.panel]}
                data-part={isOpen(folder) ? 'sheet' : undefined}
              >
                <WirePage class={styles.content} lines={folder.lines} cards={3} />
              </section>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}

/**
 * The folders from the back of the deck to the front; the last one is open. `surface` is the folder's grey, `label`
 * the width of its tab's text bar and `lines` how many text bars its page shows.
 */
const folders = [
  { id: 'one', number: '01', surface: '#dcdcd8', label: '5.4cqw', lines: 2, dark: false },
  { id: 'two', number: '02', surface: '#2b2b2a', label: '7cqw', lines: 3, dark: true },
  { id: 'three', number: '03', surface: '#e8e8e5', label: '4.6cqw', lines: 2, dark: false },
  { id: 'four', number: '04', surface: '#d3d3cf', label: '6.2cqw', lines: 3, dark: false },
  { id: 'five', number: '05', surface: '#f6f6f4', label: '5cqw', lines: 2, dark: false }
];

type Folder = (typeof folders)[number];

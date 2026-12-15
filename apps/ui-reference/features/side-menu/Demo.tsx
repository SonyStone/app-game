import { For } from 'solid-js';
import { wire, WirePage } from '../../src/wire/Wire';
import { createSideMenu } from './createSideMenu';
import styles from './Demo.module.css';

/** The side menu over a wireframe page: an icon button in the corner, three groups of entries in a dark panel. */
export default function SideMenuDemo() {
  const menu = createSideMenu();

  return (
    <div class={styles.root} {...menu.root}>
      <nav class={styles.panel} data-part="panel" aria-label="Menu" {...menu.panel}>
        <For each={groups}>
          {(group, groupIndex) => (
            <div class={styles.group} role="group">
              <span class={styles.caption} data-part="caption" />
              <For each={group}>
                {(width, index) => (
                  <button
                    class={styles.entry}
                    data-part="entry"
                    style={{ '--entry': groupIndex() * 4 + index() }}
                    onClick={menu.close}
                  >
                    <span style={{ width }} />
                  </button>
                )}
              </For>
            </div>
          )}
        </For>
      </nav>
      <div class={styles.card} data-part="card" {...menu.card}>
        <WirePage lines={3} cards={3} />
        <div class={styles.shade} data-part="shade" />
      </div>
      <button class={styles.back} data-part="back" {...menu.back} />
      <button
        class={[wire.chip, styles.trigger]}
        data-part="trigger"
        aria-label={menu.open() ? 'Close menu' : 'Open menu'}
        {...menu.trigger}
      >
        <span class={styles.plus} aria-hidden="true" />
      </button>
    </div>
  );
}

/** The widths of the entries' text bars, by group. */
const groups = [
  ['3.4em', '2.6em', '4.4em', '3.8em'],
  ['5em', '4.2em', '4.6em'],
  ['3.6em', '3.2em']
];

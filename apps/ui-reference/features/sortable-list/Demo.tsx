import { createDnd, reorderItems } from 'solid-dnd';
import { createSignal, For, Show } from 'solid-js';
import { WireLabel } from '../../src/wire/Wire';
import styles from './Demo.module.css';

/** Single-item sorting using solid-dnd; the local overlay stays clipped to this demo's box. */
export default function SortableListDemo() {
  const [items, setItems] = createSignal(['Alpha', 'Bravo', 'Charlie', 'Delta'].map((label) => ({ id: label, label })));
  const [layout, setLayout] = createSignal<'vertical' | 'grid'>('vertical');
  const [container, setContainer] = createSignal<HTMLDivElement>();
  const [message, setMessage] = createSignal('Drag a row to reorder');
  let root: HTMLDivElement | undefined;
  const dnd = createDnd({
    items,
    getKey: (item) => item.id,
    getContainerElement: container,
    containerKey: 'items',
    layout,
    multiselect: false,
    resolveDraggedKeys: (key) => [key],
    duration: 200,
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    onDrop: (keys, place) => {
      const next = reorderItems(items(), keys, place, (item) => item.id);
      setItems(next);
      setMessage(`${keys[0]} placed at position ${next.findIndex((item) => item.id === keys[0]) + 1}`);
    },
    onCancel: () => setMessage('Cancelled; order unchanged')
  });

  return (
    <div
      ref={(element) => {
        root = element;
      }}
      class={styles.root}
      data-layout={layout()}
    >
      <div class={styles.toolbar} aria-label="Layout">
        <button
          data-part="list-mode"
          aria-label="List layout"
          aria-pressed={layout() === 'vertical' ? 'true' : 'false'}
          disabled={dnd.isDragging()}
          onClick={() => setLayout('vertical')}
        >
          <span aria-hidden="true">☰</span>
        </button>
        <button
          data-part="grid-mode"
          aria-label="Grid layout"
          aria-pressed={layout() === 'grid' ? 'true' : 'false'}
          disabled={dnd.isDragging()}
          onClick={() => setLayout('grid')}
        >
          <span aria-hidden="true">▦</span>
        </button>
        <span data-hint>Drag to reorder</span>
      </div>
      <div ref={setContainer} class={styles.items} data-part="collection" role="list" aria-label="Sortable items">
        <For each={dnd.displayItems()}>
          {(binding) =>
            binding.gap ? (
              <div
                ref={binding.ref}
                class={styles.gap}
                data-part="gap"
                aria-hidden="true"
                style={{ height: `${binding.height}px` }}
              />
            ) : (
              <div
                ref={binding.ref}
                onPointerDown={binding.onPointerDown}
                class={styles.item}
                role="listitem"
                data-part={`item-${binding.key}`}
                aria-label={binding.item.label}
              >
                <ItemContent label={binding.item.label} />
              </div>
            )
          }
        </For>
      </div>
      <p data-hint class={styles.hint} role="status" aria-live="polite">
        {message()}
      </p>
      <Show when={dnd.drag.overlay()}>
        {(overlay) => (
          <div
            class={[styles.item, styles.overlay]}
            data-part="overlay"
            aria-hidden="true"
            style={{
              left: `${overlay().x - (root?.getBoundingClientRect().left ?? 0)}px`,
              top: `${overlay().y - (root?.getBoundingClientRect().top ?? 0)}px`,
              width: `${overlay().width}px`,
              height: `${overlay().height}px`
            }}
          >
            <ItemContent label={dnd.drag.draggedItems()[0]?.label ?? ''} />
          </div>
        )}
      </Show>
    </div>
  );
}

/** Shared row content keeps the floating copy the same shape as its source. */
function ItemContent(props: { label: string }) {
  return (
    <>
      <span class={styles.grip} data-part="grip" aria-hidden="true">
        ⠿
      </span>
      <span aria-hidden="true">{props.label.slice(0, 1)}</span>
      <WireLabel width="30%" />
      <WireLabel width="25%" class={styles.filler} />
    </>
  );
}

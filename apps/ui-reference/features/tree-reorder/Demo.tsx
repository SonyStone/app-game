import { createEventListener } from '@solid-primitives/event-listener';
import { createSignal, createStore, Show } from 'solid-js';
import { AdvancedBlockTree, type Place, type SelectionEvent } from 'solid-nest';
import { WireLabel } from '../../src/wire/Wire';
import styles from './Demo.module.css';
import { findLayer, initialTree, moveLayers, removeLayers, type Layer } from './tree';

/** A compact layer panel using solid-nest's pointer gestures, hit testing and markers. */
export default function OutlineDemo() {
  const media = typeof window === 'undefined' ? undefined : window.matchMedia('(prefers-reduced-motion: reduce)');
  const [reducedMotion, setReducedMotion] = createSignal(media?.matches ?? false);
  createEventListener(
    () => media,
    'change',
    (event) => setReducedMotion(event.matches)
  );
  const [root, setRoot] = createStore(initialTree());
  const [selection, setSelection] = createSignal<{ blocks?: string[]; place?: Place<string> }>({});
  const [collapsed, setCollapsed] = createSignal<Record<string, boolean>>({ archive: true });
  const [message, setMessage] = createSignal('Drag a row beside or into a group.');
  const container = (group: Layer) => ({
    key: group.key,
    accepts: ['group', 'brush'],
    spacing: 3,
    getBlocks: () => group.children
  });
  const reorder = (keys: string[], place: Place<string>) => {
    let accepted = false;
    setRoot((draft) => {
      accepted = moveLayers(draft, keys, place);
    });
    setMessage(
      accepted
        ? `Moved to ${findLayer(root, place.parent)?.name ?? 'group'}.`
        : 'Rejected: a group cannot contain itself or its parent.'
    );
  };
  const select = (event: SelectionEvent<string>) => {
    // Keep the last row selection when focus moves to the external move commands.
    if (event.kind === 'blocks') {
      setSelection({ blocks: event.blocks });
    } else if (event.kind === 'place') {
      setSelection({ place: event.place });
    }
  };

  return (
    <section class={styles.root} data-part="outline" aria-label="Layer outline">
      <header data-hint class={styles.toolbar}>
        <button
          data-hint
          data-part="reset"
          onClick={() => {
            setRoot(() => initialTree());
            setSelection({});
            setCollapsed({ archive: true });
            setMessage('Drag a row beside or into a group.');
          }}
        >
          Reset
        </button>
      </header>
      <div class={styles.scroller}>
        <AdvancedBlockTree
          root={container(root)}
          getKey={(block: Layer) => block.key}
          getOptions={(block) => ({ tag: block.type })}
          getContainers={(block) => (block.type === 'group' ? [container(block)] : [])}
          selection={selection()}
          onSelectionChange={select}
          onReorder={(event) => reorder(event.keys, event.place)}
          onRemove={(event) => {
            setRoot((draft) => removeLayers(draft, event.keys));
            setSelection({});
            setMessage('Selected layers deleted. Reset restores them.');
          }}
          transitionDuration={reducedMotion() ? 0 : 200}
          touchDragDelay={350}
          fixedHeightWhileDragging
          dropzone={() => <div class={styles.marker} data-part="insertion-marker" />}
          placeholder={() => (
            <div class={styles.empty} aria-label="Empty group">
              <WireLabel width="3em" />
            </div>
          )}
          dragContainer={(props) => (
            <div class={styles.ghost} data-part="ghost">
              <WireLabel width="4em" />
              {props.blocks.length}
            </div>
          )}
        >
          {(props) => (
            <div
              class={styles.block}
              data-selected={props.selected ? '' : undefined}
              data-dragging={props.dragging ? '' : undefined}
            >
              <div class={styles.row} data-drag-handle data-part={`row-${props.block.key}`}>
                <Show when={props.block.type === 'group'} fallback={<span class={styles.thumb} aria-hidden="true" />}>
                  <button
                    class={styles.toggle}
                    data-part="disclosure"
                    aria-label={`Toggle ${props.block.name}`}
                    aria-expanded={collapsed()[props.block.key] ? 'false' : 'true'}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => setCollapsed((value) => ({ ...value, [props.block.key]: !value[props.block.key] }))}
                  >
                    {collapsed()[props.block.key] ? '▸' : '▾'}
                  </button>
                </Show>
                <button
                  class={styles.name}
                  aria-label={props.block.name}
                  aria-pressed={props.selected ? 'true' : 'false'}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelection({ blocks: [props.block.key] });
                    }
                  }}
                >
                  <WireLabel width={props.block.type === 'group' ? '4em' : '3em'} />
                  <span aria-hidden="true">{props.block.key === 'archive' ? 'R' : props.block.name.slice(0, 1)}</span>
                </button>
                <span class={styles.grip} aria-hidden="true">
                  ⠿
                </span>
              </div>
              <Show when={props.block.type === 'group' && !collapsed()[props.block.key]}>
                <div class={styles.children} data-part="group-children">
                  {props.children}
                </div>
              </Show>
            </div>
          )}
        </AdvancedBlockTree>
      </div>
      <footer data-hint class={styles.footer}>
        <div class={styles.commands} data-part="move-commands">
          <button onClick={() => reorder(selection().blocks ?? [], { parent: 'root', before: 'artwork' })}>
            To top
          </button>
          <button onClick={() => reorder(selection().blocks ?? [], { parent: 'archive', before: null })}>
            Into Archive
          </button>
          <button data-part="reject-self" onClick={() => reorder(['artwork'], { parent: 'artwork', before: null })}>
            Try self-drop
          </button>
        </div>
        <span data-part="status" role="status">
          {message()}
        </span>
      </footer>
    </section>
  );
}

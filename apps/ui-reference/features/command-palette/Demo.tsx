import { createEventListener } from '@solid-primitives/event-listener';
import { createEffect, createSignal, createUniqueId, For, Show } from 'solid-js';
import { WirePage } from '../../src/wire/Wire';
import { createCommandPalette } from './createCommandPalette';
import styles from './Demo.module.css';

/** A scoped editor with real search input and executable commands. */
export default function CommandPaletteDemo() {
  const [message, setMessage] = createSignal('Ready');
  const commands = ['New layer', 'Duplicate layer', 'Hide layer', 'Zoom to fit'].map((title, index) => ({
    id: String(index),
    title,
    keywords: index === 0 ? 'create add' : index === 3 ? 'view canvas' : undefined,
    run: () => setMessage(`Ran: ${title}`)
  }));
  const { isOpen, query, results, activeIndex, setQuery, open, escape, move, run } = createCommandPalette({
    commands: () => commands
  });
  const id = createUniqueId();
  let root!: HTMLDivElement;
  let input: HTMLInputElement | undefined;
  let trigger!: HTMLButtonElement;
  let restoreFocus = false;

  const show = (trusted: boolean) => {
    restoreFocus = trusted;
    open();
  };
  const dismiss = () => {
    escape();
  };
  const execute = (index = activeIndex()) => {
    run(index);
  };

  createEffect(isOpen, (opened) => {
    if (opened && restoreFocus) {
      input?.focus({ preventScroll: true });
    } else if (!opened && restoreFocus) {
      trigger.focus({ preventScroll: true });
    }
  });
  createEffect(activeIndex, (index) => {
    root.querySelector(`[data-result-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
  });
  createEventListener(window, 'keydown', (event) => {
    if (!event.isTrusted || event.defaultPrevented || event.isComposing || !root.contains(event.target as Node)) {
      return;
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      show(true);
    }
  });

  return (
    <div
      ref={(element) => {
        root = element;
      }}
      class={styles.root}
      data-part="app"
      tabindex={0}
      aria-label="Example editor. Control or Command K opens commands."
      onKeyDown={(event) => {
        if (event.isComposing || !isOpen()) {
          return;
        }

        if (event.key === 'Escape') {
          event.preventDefault();
          dismiss();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          move(event.key === 'ArrowDown' ? 1 : -1);
        } else if (event.key === 'Enter' && event.target === input) {
          event.preventDefault();
          execute();
        } else if (event.key === 'Enter' && !event.isTrusted) {
          event.preventDefault();
          execute();
        }
      }}
    >
      <div class={styles.window}>
        <div class={styles.page} inert={isOpen()}>
          <button
            ref={(element) => {
              trigger = element;
            }}
            data-part="trigger"
            aria-label="Open commands"
            class={styles.trigger}
            onClick={(event) => show(event.isTrusted)}
          >
            <span aria-hidden="true">⌕</span>
          </button>
          <WirePage lines={3} cards={2} />
        </div>
        <output class={styles.status} data-part="status" data-hint aria-live="polite">
          {message()}
        </output>
      </div>
      <Show when={isOpen()}>
        <div class={styles.shade} data-part="scrim" onClick={dismiss}>
          <section
            class={styles.palette}
            data-part="palette"
            role="dialog"
            aria-label="Command palette"
            onClick={(event) => event.stopPropagation()}
          >
            <div class={styles.search}>
              <input
                ref={(element) => {
                  input = element;
                }}
                data-part="query"
                role="combobox"
                aria-label="Search commands"
                aria-expanded="true"
                aria-autocomplete="list"
                aria-controls={`${id}-list`}
                aria-activedescendant={activeIndex() < 0 ? undefined : `${id}-${activeIndex()}`}
                value={query()}
                onInput={(event) => setQuery(event.currentTarget.value)}
                autocomplete="off"
                spellcheck={false}
              />
              <button aria-label="Close commands" onClick={dismiss}>
                ×
              </button>
            </div>
            <div
              class={styles.results}
              id={`${id}-list`}
              role="listbox"
              aria-label="Matching commands"
              data-part="results"
            >
              <For
                each={results()}
                fallback={
                  <p class={styles.empty} data-hint>
                    No commands found
                  </p>
                }
              >
                {(result, index) => (
                  <button
                    id={`${id}-${index()}`}
                    class={styles.row}
                    data-part="result"
                    data-result-index={index()}
                    role="option"
                    aria-selected={index() === activeIndex() ? 'true' : 'false'}
                    tabindex={-1}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => execute(index())}
                  >
                    <span>
                      <For each={result.command.title.split('')}>
                        {(letter, offset) => (
                          <span data-part="match" class={result.matches.includes(offset()) ? styles.match : undefined}>
                            {letter === ' ' ? '\u00a0' : letter}
                          </span>
                        )}
                      </For>
                    </span>
                    <span aria-hidden="true">{index() === activeIndex() ? '↵' : ''}</span>
                  </button>
                )}
              </For>
            </div>
            <div class={styles.hint} data-hint>
              ↑↓ choose · Enter run · Esc close
            </div>
          </section>
        </div>
      </Show>
    </div>
  );
}

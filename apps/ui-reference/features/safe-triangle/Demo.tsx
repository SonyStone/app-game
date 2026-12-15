import { createEventListener } from '@solid-primitives/event-listener';
import { createSignal, createUniqueId, For, Show } from 'solid-js';
import { WireLabel } from '../../src/wire/Wire';
import { containsPoint, createMenuAim } from './createMenuAim';
import styles from './Demo.module.css';

/** A right-opening category menu with its hover guard drawn over the rows it protects. */
export default function SafeTriangleDemo() {
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const [showTriangle, setShowTriangle] = createSignal(true);
  const [chosen, setChosen] = createSignal('Choose a category');
  const id = createUniqueId();
  const rows: HTMLButtonElement[] = [];
  let panel: HTMLDivElement | undefined;
  const { active, triangle, move, activate, cancel } = createMenuAim({
    itemAt: (point) => {
      const index = rows.findIndex((row) => containsPoint(row.getBoundingClientRect(), point));
      return index < 0 ? undefined : groups[index]?.label;
    },
    submenuRect: () => panel?.getBoundingClientRect()
  });
  const group = () => groups.find((item) => item.label === active());
  createEventListener(root, 'pointermove', (event) => {
    if (event.pointerType === 'mouse' || (event.pointerType === 'pen' && event.buttons === 0)) {
      move({ x: event.clientX, y: event.clientY });
    }
  });
  createEventListener(root, 'pointerout', (event) => {
    if (!(event.relatedTarget instanceof Node) || !root()?.contains(event.relatedTarget)) {
      cancel();
    }
  });
  const points = () => {
    const box = root()?.getBoundingClientRect();
    const shape = triangle();
    return box && shape
      ? [shape.apex, shape.top, shape.bottom].map((p) => `${p.x - box.left},${p.y - box.top}`).join(' ')
      : '';
  };
  const focusRow = (index: number) => rows[(index + groups.length) % groups.length]?.focus();

  return (
    <div ref={setRoot} class={styles.root}>
      <header class={styles.header} data-hint>
        <span>Move diagonally →</span>
        <label data-part="triangle-toggle">
          <input type="checkbox" checked={showTriangle()} onChange={(e) => setShowTriangle(e.currentTarget.checked)} />
          Triangle
        </label>
      </header>
      <div class={styles.menus} data-part="menu">
        <div class={styles.categories} role="menu" aria-label="Categories">
          <For each={groups}>
            {(item, index) => (
              <button
                ref={(element) => {
                  rows[groups.indexOf(item)] = element;
                }}
                data-part={`item-${index()}`}
                class={styles.item}
                data-active={active() === item.label ? '' : undefined}
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={active() === item.label ? 'true' : 'false'}
                aria-controls={active() === item.label ? id : undefined}
                onClick={() => activate(item.label)}
                onFocus={() => activate(item.label)}
                onKeyDown={(event) => {
                  if (['ArrowDown', 'ArrowUp', 'ArrowRight', 'Escape', 'Home', 'End'].includes(event.key)) {
                    event.preventDefault();
                  }
                  if (event.key === 'ArrowDown') {
                    focusRow(index() + 1);
                  }
                  if (event.key === 'ArrowUp') {
                    focusRow(index() - 1);
                  }
                  if (event.key === 'Home') {
                    focusRow(0);
                  }
                  if (event.key === 'End') {
                    focusRow(groups.length - 1);
                  }
                  if (event.key === 'Escape') {
                    activate(undefined);
                  }
                  if (event.key === 'ArrowRight') {
                    activate(item.label);
                    queueMicrotask(() => panel?.querySelector('button')?.focus());
                  }
                }}
              >
                {item.label}
                <span aria-hidden="true">›</span>
              </button>
            )}
          </For>
        </div>
        <div
          ref={(element) => {
            panel = element;
          }}
          class={styles.submenu}
          data-part="submenu"
          id={id}
          role="menu"
          aria-label={active() ?? 'Submenu'}
        >
          <Show
            when={group()}
            fallback={
              <div class={styles.empty}>
                <WireLabel width="65%" />
                <WireLabel width="85%" />
              </div>
            }
          >
            {(current) => (
              <>
                <For each={current().options}>
                  {(option, index) => (
                    <button
                      role="menuitem"
                      data-part="option"
                      onClick={() => setChosen(option)}
                      onKeyDown={(event) => {
                        const buttons = panel?.querySelectorAll('button');
                        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                          event.preventDefault();
                          const direction = event.key === 'ArrowDown' ? 1 : -1;
                          buttons?.[
                            (index() + direction + current().options.length) % current().options.length
                          ]?.focus();
                        }
                        if (event.key === 'ArrowLeft' || event.key === 'Escape') {
                          event.preventDefault();
                          focusRow(groups.findIndex((item) => item.label === active()));
                          if (event.key === 'Escape') {
                            activate(undefined);
                          }
                        }
                      }}
                    >
                      {option}
                    </button>
                  )}
                </For>
              </>
            )}
          </Show>
        </div>
      </div>
      <svg
        class={styles.triangle}
        data-part="safe-area"
        aria-hidden="true"
        data-aiming={triangle()?.aiming ? '' : undefined}
      >
        <polygon points={showTriangle() ? points() : ''} />
      </svg>
      <footer class={styles.footer} data-hint>
        <span data-part="aim-status">
          {triangle()?.aiming ? 'Aiming · sibling held' : 'Tracking · 400 ms rest releases'}
        </span>
        <span aria-live="polite">{chosen()}</span>
      </footer>
    </div>
  );
}

const groups = [
  { label: 'Status', options: ['Backlog', 'In progress', 'Done', 'Archived'] },
  { label: 'People', options: ['Anyone', 'Ann Lee', 'Bo Chen', 'Unassigned'] },
  { label: 'Priority', options: ['Urgent', 'High', 'Medium', 'Low'] },
  { label: 'Labels', options: ['Bug', 'Feature', 'Docs', 'Improvement'] }
];

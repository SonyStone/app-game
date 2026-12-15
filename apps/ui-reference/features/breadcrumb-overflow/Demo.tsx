import { createEventListener } from '@solid-primitives/event-listener';
import { For, Show, createEffect, createSignal, createUniqueId, onCleanup } from 'solid-js';
import { WirePage } from '../../src/wire/Wire';
import styles from './Demo.module.css';
import { createOverflowList } from './createOverflowList';

/** Resizable breadcrumb trail with stable measurement copies and a keyboard-operable ancestor menu. */
export default function Demo() {
  const items = ['Workspace', 'Design studio', 'Client projects', 'Component library', 'Draft'];
  const [width, setWidth] = createSignal(100);
  const [direction, setDirection] = createSignal<'start' | 'end'>('start');
  const [open, setOpen] = createSignal(false);
  const [selected, setSelected] = createSignal('Draft');
  const [container, setContainer] = createSignal<HTMLElement>();
  const [rail, setRail] = createSignal<HTMLElement>();
  const [marker, setMarker] = createSignal<HTMLElement>();
  let root!: HTMLDivElement;
  let trigger: HTMLButtonElement | undefined;
  const [menu, setMenu] = createSignal<HTMLDivElement>();
  let drag: { id: number; x: number; width: number; handle: HTMLElement } | undefined;
  const menuId = createUniqueId();
  const partition = createOverflowList({
    items: () => items,
    collapseFrom: direction,
    minimumVisible: () => 1,
    container,
    measurements: () => Array.from(rail()?.querySelectorAll<HTMLElement>('[data-measure]') ?? []),
    overflowMeasurement: marker,
    gap: 14
  });
  const close = (restore = false) => {
    setOpen(false);
    if (restore) {
      trigger?.focus();
    }
  };
  const menuItems = () => Array.from(menu()?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
  createEffect(
    () => (open() ? menu() : undefined),
    (value) => {
      if (value) {
        value.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
      }
    }
  );
  createEffect(
    () => partition().overflow.length,
    (count) => {
      if (!count) {
        close();
      }
    }
  );
  createEventListener(
    () => (typeof document === 'undefined' ? [] : document),
    'pointerdown',
    (event) => {
      // Other previews' scripted presses reach the document too; only a person's press elsewhere closes the menu.
      if (!event.isTrusted && !root.contains(event.target as Node)) {
        return;
      }

      if (!root.contains(event.target as Node)) {
        close();
      }
    }
  );
  createEventListener(
    () => (typeof window === 'undefined' ? [] : window),
    'pointermove',
    (event) => {
      if (drag?.id === event.pointerId) {
        setWidth(Math.max(48, Math.min(100, drag.width + ((event.clientX - drag.x) / root.clientWidth) * 100)));
        close();
      }
    }
  );
  const finish = (event: PointerEvent) => {
    if (drag?.id === event.pointerId) {
      if (drag.handle.hasPointerCapture(event.pointerId)) {
        drag.handle.releasePointerCapture(event.pointerId);
      }
      drag = undefined;
    }
  };
  createEventListener(() => (typeof window === 'undefined' ? [] : window), ['pointerup', 'pointercancel'], finish);
  onCleanup(() => {
    if (drag?.handle.hasPointerCapture(drag.id)) {
      drag.handle.releasePointerCapture(drag.id);
    }
    drag = undefined;
  });

  const overflow = () => (
    <li class={styles.overflow}>
      <button
        ref={(element) => {
          trigger = element;
        }}
        data-part="overflow"
        aria-label="Hidden breadcrumbs"
        aria-haspopup="menu"
        aria-controls={menuId}
        aria-expanded={open() ? 'true' : 'false'}
        onClick={() => setOpen(!open())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        …
      </button>
      <Show when={open()}>
        <div
          ref={(element) => {
            setMenu(element);
          }}
          id={menuId}
          role="menu"
          aria-label="Hidden breadcrumbs"
          data-part="menu"
          class={styles.menu}
          onKeyDown={(event) => {
            const entries = menuItems();
            const index = entries.indexOf(document.activeElement as HTMLButtonElement);
            if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
              event.preventDefault();
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? entries.length - 1
                    : (index + (event.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length;
              entries[next]?.focus();
            }
            if (event.key === 'Tab') {
              close(true);
            }
          }}
        >
          <For each={partition().overflow}>
            {(item) => (
              <button
                role="menuitem"
                tabindex={-1}
                data-part="menu-item"
                onClick={() => {
                  setSelected(item);
                  close(true);
                }}
              >
                {item}
              </button>
            )}
          </For>
        </div>
      </Show>
    </li>
  );
  return (
    <div
      ref={(element) => {
        root = element;
      }}
      class={styles.root}
      data-direction={direction()}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open()) {
          event.preventDefault();
          close(true);
        }
      }}
      onFocusOut={(event) => {
        if (event.relatedTarget && !root.contains(event.relatedTarget as Node)) {
          close();
        }
      }}
    >
      <header>
        <button
          data-part="direction"
          aria-label={`Collapse from ${direction()}; switch boundary`}
          onClick={() => {
            close();
            setDirection(direction() === 'start' ? 'end' : 'start');
          }}
        >
          <span aria-hidden="true">↔</span>
        </button>
      </header>
      <div class={styles.box} data-part="box" style={{ width: `${width()}%` }}>
        <nav aria-label="Breadcrumb" ref={setContainer} data-part="trail">
          <ol class={styles.trail}>
            <Show when={direction() === 'start' && partition().overflow.length}>{overflow()}</Show>
            <For each={partition().visible}>
              {(item) => (
                <li data-part="crumb">
                  <button aria-current={item === 'Draft' ? 'page' : undefined} onClick={() => setSelected(item)}>
                    {item}
                  </button>
                </li>
              )}
            </For>
            <Show when={direction() === 'end' && partition().overflow.length}>{overflow()}</Show>
          </ol>
        </nav>
        <WirePage lines={2} cards={1} />
        <button
          data-part="resize"
          class={styles.handle}
          aria-label="Resize breadcrumb box"
          onPointerDown={(event) => {
            if (event.button !== 0 || drag) {
              return;
            }
            event.preventDefault();
            drag = { id: event.pointerId, x: event.clientX, width: width(), handle: event.currentTarget };
            if (event.isTrusted) {
              event.currentTarget.setPointerCapture(event.pointerId);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.preventDefault();
              setWidth(Math.max(48, Math.min(100, width() + (event.key === 'ArrowLeft' ? -5 : 5))));
            }
          }}
        >
          ↔
        </button>
      </div>
      <p data-part="status" data-hint>
        {selected()} · {partition().overflow.length} hidden
        <br />
        Drag the right edge to resize
      </p>
      <div ref={setRail} class={styles.measurements} aria-hidden="true" inert>
        <For each={items}>{(item) => <button data-measure="">{item}</button>}</For>
        <button ref={setMarker}>…</button>
      </div>
    </div>
  );
}

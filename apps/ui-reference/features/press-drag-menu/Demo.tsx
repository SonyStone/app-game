import { createEventListener } from '@solid-primitives/event-listener';
import { createResizeObserver } from '@solid-primitives/resize-observer';
import { createEffect, createSignal, createUniqueId, For } from 'solid-js';
import { WirePage } from '../../src/wire/Wire';
import { createPressMenu, placePressMenu } from './createPressMenu';
import styles from './Demo.module.css';

/** Tool groups with the same gesture at the top and bottom of a contained stage. */
export default function PressMenuDemo() {
  const [stage, setStage] = createSignal<HTMLDivElement>();
  const [selected, setSelected] = createSignal('Pencil');
  return (
    <div ref={setStage} class={styles.root} data-part="stage">
      <div class={styles.canvas}>
        <WirePage lines={3} cards={2} />
      </div>
      <div class={styles.top} role="toolbar" aria-label="Drawing tools" data-part="toolbar">
        <ToolGroup stage={stage} selected={selected()} onPick={setSelected} part="trigger" />
        <button class={styles.plain} aria-label="Move tool">
          ↖
        </button>
        <ToolGroup stage={stage} selected={selected()} onPick={setSelected} part="shape-trigger" shape />
      </div>
      <output class={styles.status} data-part="selection" data-hint aria-live="polite">
        {selected()}
      </output>
      <div class={styles.bottom}>
        <ToolGroup stage={stage} selected={selected()} onPick={setSelected} part="bottom-trigger" />
        <span data-hint>Same menu, near the edge</span>
      </div>
    </div>
  );
}

/** One independently owned menu, its trigger and DOM adapter. */
function ToolGroup(props: {
  stage: () => HTMLDivElement | undefined;
  selected: string;
  onPick: (item: string) => void;
  part: string;
  shape?: boolean;
}) {
  let trigger!: HTMLButtonElement;
  let panel!: HTMLDivElement;
  const id = createUniqueId();
  const items = props.shape ? ['Rectangle', 'Ellipse', 'Polygon'] : ['Pencil', 'Brush', 'Eraser'];
  const menu = createPressMenu<string>({ onPick: props.onPick });
  const open = () => menu.state().origin !== undefined;
  const [position, setPosition] = createSignal({ left: 8, top: 8, above: false });
  const place = (stage = props.stage()) => {
    const root = stage?.getBoundingClientRect();
    if (!root || !panel || !trigger) {
      return;
    }

    const anchor = trigger.getBoundingClientRect();
    const rect = panel.getBoundingClientRect();
    setPosition(
      placePressMenu(
        { left: anchor.left - root.left, top: anchor.top - root.top, width: anchor.width, height: anchor.height },
        rect,
        root
      )
    );
  };
  createEffect(
    () => ({ isOpen: open(), stage: props.stage() }),
    ({ isOpen, stage }) => {
      if (isOpen && stage) {
        place(stage);
      }
    }
  );
  createResizeObserver(
    () => props.stage(),
    () => place()
  );

  const itemAt = (event: PointerEvent) => {
    // Scripted pointers must look beneath the gallery's navigation cover.
    const candidates = event.isTrusted
      ? [document.elementFromPoint(event.clientX, event.clientY)]
      : document.elementsFromPoint(event.clientX, event.clientY);
    const item = candidates
      .map((element) => element?.closest<HTMLButtonElement>('[role="menuitemradio"]'))
      .find((element) => element && panel.contains(element) && !element.disabled);
    return item?.dataset.value;
  };
  createEventListener(window, 'pointermove', (event) => menu.move(event.pointerId, itemAt(event)));
  createEventListener(window, 'pointerup', (event) => menu.release(event.pointerId, itemAt(event)));
  createEventListener(window, 'pointercancel', (event) => menu.cancel(event.pointerId));
  createEventListener(window, 'pointerdown', (event) => {
    if (!event.isTrusted && !props.stage()?.contains(event.target as Node)) {
      return;
    }

    if (open() && !trigger.contains(event.target as Node) && !panel.contains(event.target as Node)) {
      menu.close();
    }
  });
  const closeWithFocus = () => {
    if (panel.contains(document.activeElement)) {
      trigger.focus({ preventScroll: true });
    }

    menu.close();
  };
  createEventListener(window, 'keydown', (event) => {
    if (event.key === 'Escape' && open() && props.stage()?.contains(document.activeElement)) {
      event.preventDefault();
      closeWithFocus();
    }
  });
  const hover = (event: PointerEvent) => {
    if (event.pointerType !== 'touch' && event.buttons === 0) {
      menu.enter();
    }
  };
  const focusItem = (index: number) => panel.querySelectorAll<HTMLButtonElement>('button')[index]?.focus();
  return (
    <>
      <button
        ref={(element) => {
          trigger = element;
        }}
        class={styles.trigger}
        data-part={props.part}
        aria-label={props.shape ? 'Shape tools' : 'Drawing tools'}
        aria-haspopup="menu"
        aria-expanded={open() ? 'true' : 'false'}
        aria-controls={id}
        onPointerEnter={hover}
        onPointerLeave={menu.leave}
        onPointerDown={(event) => {
          if (event.button !== 0) {
            return;
          }

          event.preventDefault();
          trigger.focus({ preventScroll: true });
          menu.press(event.pointerId);
        }}
        onClick={(event) => {
          if (event.detail === 0) {
            const wasOpen = open();
            menu.toggleKeyboard();
            if (!wasOpen) {
              queueMicrotask(() => focusItem(0));
            }
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            if (!open()) {
              menu.toggleKeyboard();
            }

            queueMicrotask(() => focusItem(0));
          }
        }}
      >
        <span aria-hidden="true">{props.shape ? '□' : '✎'}</span>
        <small aria-hidden="true">◢</small>
      </button>
      <div
        ref={(element) => {
          panel = element;
        }}
        id={id}
        class={styles.menu}
        data-part="menu"
        data-above={position().above ? '' : undefined}
        role="menu"
        aria-label={props.shape ? 'Shape tools' : 'Drawing tools'}
        hidden={!open()}
        style={{ left: `${position().left}px`, top: `${position().top}px` }}
        onPointerEnter={hover}
        onPointerLeave={menu.leave}
        onFocusOut={(event) => {
          if (!panel.contains(event.relatedTarget as Node) && event.relatedTarget !== trigger) {
            menu.close();
          }
        }}
        onKeyDown={(event) => {
          const buttons = [...panel.querySelectorAll<HTMLButtonElement>('button')];
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? buttons.length - 1
                : event.key === 'ArrowDown'
                  ? (index + 1) % buttons.length
                  : event.key === 'ArrowUp'
                    ? (index + buttons.length - 1) % buttons.length
                    : undefined;
          if (next !== undefined) {
            event.preventDefault();
            focusItem(next);
          }
        }}
      >
        <For each={items}>
          {(item) => (
            <button
              role="menuitemradio"
              aria-checked={props.selected === item ? 'true' : 'false'}
              tabindex={-1}
              data-part="item"
              data-value={item}
              data-highlighted={menu.state().highlighted === item ? '' : undefined}
              onClick={() => {
                menu.pick(item);
                trigger.focus({ preventScroll: true });
              }}
            >
              <span aria-hidden="true">{props.selected === item ? '●' : '○'}</span>
              {item}
            </button>
          )}
        </For>
      </div>
    </>
  );
}

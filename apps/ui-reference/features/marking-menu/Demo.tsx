import { createEventListener } from '@solid-primitives/event-listener';
import { createSignal, For, onCleanup, Show } from 'solid-js';
import { WirePage } from '../../src/wire/Wire';
import { createMarkingMenu, markingLayout, type MarkingItem } from './createMarkingMenu';
import styles from './Demo.module.css';

/** One ring supports holding then tapping, or a single directional press and release. */
export default function MarkingMenuDemo() {
  let root!: HTMLDivElement;
  const [target, setTarget] = createSignal<HTMLDivElement>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: { id: number; x: number; y: number } | undefined;
  let captured: number | undefined;
  let releasedAt = -Infinity;
  const [result, setResult] = createSignal('Hold anywhere');
  const items: MarkingItem[] = [
    { id: 'brush', label: 'Brush', slot: 0, run: () => setResult('Brush chosen') },
    { id: 'erase', label: 'Erase', slot: 2, run: () => setResult('Erase chosen') },
    { id: 'fill', label: 'Fill', slot: 3, run: () => setResult('Fill chosen') },
    { id: 'select', label: 'Select', slot: 4, run: () => setResult('Select chosen') },
    { id: 'undo', label: 'Undo', slot: 6, run: () => setResult('Undo chosen') },
    { id: 'redo', label: 'Redo', slot: 7, disabled: true, run: () => {} }
  ];
  const { center, highlighted, open, close, choose, move, release, cancel, highlight } = createMarkingMenu({
    items: () => items
  });
  const point = (event: PointerEvent) => {
    const box = root.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const clearPending = () => {
    clearTimeout(timer);
    timer = undefined;
    pending = undefined;
  };
  const releaseCapture = () => {
    const id = captured;
    captured = undefined;
    if (id !== undefined && root.hasPointerCapture(id)) {
      root.releasePointerCapture(id);
    }
  };
  const dismiss = () => {
    clearPending();
    releaseCapture();
    close();
    root.focus({ preventScroll: true });
  };
  const start = (event: PointerEvent) => {
    releasedAt = -Infinity;
    if (pending || captured !== undefined || (event.button !== 0 && event.button !== 2)) {
      return;
    }

    if ((event.target as Element).closest('button') && event.button === 0) {
      return;
    }

    if (center() && event.button === 0) {
      dismiss();
      return;
    }

    event.preventDefault();
    root.focus({ preventScroll: true });
    captured = event.pointerId;
    if (event.isTrusted) {
      root.setPointerCapture(event.pointerId);
    }

    const at = point(event);
    const show = () => {
      pending = undefined;
      open(at, root.getBoundingClientRect(), event.pointerId);
    };
    if (event.button === 2) {
      show();
    } else {
      pending = { id: event.pointerId, ...at };
      timer = setTimeout(show, 350);
    }
  };
  // A long touch can click the newly mounted center after its opening release.
  createEventListener(
    target,
    'click',
    (event) => {
      if (event.timeStamp - releasedAt < 500 && event.detail !== 0) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    { capture: true }
  );
  createEventListener(window, 'pointermove', (event) => {
    if (pending?.id === event.pointerId && Math.hypot(point(event).x - pending.x, point(event).y - pending.y) > 8) {
      clearPending();
      releaseCapture();
      return;
    }

    move(point(event), event.pointerId);
  });
  createEventListener(window, 'pointerup', (event) => {
    if (captured !== event.pointerId) {
      return;
    }

    clearPending();
    releasedAt = event.timeStamp;
    release(point(event), event.pointerId);
    releaseCapture();
  });
  createEventListener(window, 'pointercancel', (event) => {
    if (captured === event.pointerId) {
      clearPending();
      cancel(event.pointerId);
      releaseCapture();
    }
  });
  createEventListener(window, 'blur', () => {
    clearPending();
    releaseCapture();
    close();
  });
  createEventListener(window, 'resize', () => {
    clearPending();
    releaseCapture();
    close();
  });
  onCleanup(() => {
    clearPending();
    releaseCapture();
  });

  return (
    <div
      ref={(element) => {
        root = element;
        setTarget(element);
      }}
      class={styles.root}
      data-part="surface"
      tabindex={0}
      aria-label="Marking menu canvas. Hold or right press; Enter opens commands."
      onPointerDown={start}
      onLostPointerCapture={(event) => {
        if (captured === event.pointerId) {
          clearPending();
          captured = undefined;
          cancel(event.pointerId);
        }
      }}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          dismiss();
        } else if (
          (event.key === 'Enter' ||
            event.key === ' ' ||
            event.key === 'ContextMenu' ||
            (event.shiftKey && event.key === 'F10')) &&
          event.target === root
        ) {
          event.preventDefault();
          const box = root.getBoundingClientRect();
          open({ x: box.width / 2, y: box.height / 2 }, box);
          queueMicrotask(() => root.querySelector<HTMLButtonElement>('[data-part="item"]:not(:disabled)')?.focus());
        }
      }}
    >
      <div class={styles.paper}>
        <WirePage lines={3} cards={2} />
      </div>
      <span class={styles.hint} data-hint>
        Hold 350 ms · right press + flick
      </span>
      <Show when={center()}>
        {(at) => (
          <div
            class={styles.ring}
            data-part="ring"
            role="group"
            aria-label="Drawing commands"
            style={{ left: `${at().x}px`, top: `${at().y}px` }}
          >
            <button class={styles.center} data-part="dead-zone" aria-label="Close commands" onClick={dismiss}>
              ×
            </button>
            <For each={items}>
              {(item) => (
                <button
                  class={styles.item}
                  data-part="item"
                  data-highlighted={highlighted() === item.id ? 'true' : 'false'}
                  disabled={item.disabled}
                  style={{
                    left: `${Math.sin((item.slot * Math.PI) / 4) * markingLayout.radius}px`,
                    top: `${-Math.cos((item.slot * Math.PI) / 4) * markingLayout.radius}px`
                  }}
                  onPointerEnter={() => highlight(item.id)}
                  onPointerLeave={() => highlight()}
                  onFocus={() => highlight(item.id)}
                  onBlur={() => highlight()}
                  onClick={() => {
                    if (choose(item.id)) {
                      root.focus({ preventScroll: true });
                    }
                  }}
                >
                  {item.label}
                </button>
              )}
            </For>
          </div>
        )}
      </Show>
      <div class={styles.caption} data-part="caption" data-hint aria-live="polite" aria-atomic="true">
        {items.find((item) => item.id === highlighted())?.label ?? (center() ? 'Tap or flick · Esc closes' : result())}
      </div>
    </div>
  );
}

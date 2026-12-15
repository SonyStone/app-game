import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createSignal, For, onSettled } from 'solid-js';
import { WireLabel, WirePage } from '../../src/wire/Wire';
import { createSheet } from './createSheet';
import styles from './Demo.module.css';

/** A persistent phone sheet with detents and continuous content-to-sheet drag handoff. */
export default function BottomSheetDemo() {
  const [phone, setPhone] = createSignal<HTMLDivElement>();
  const size = createElementSize(phone);
  const stops = () => {
    const height = size.height ?? 240;
    return [Math.min(72, height * 0.3), height * 0.52, height - 16] as const;
  };
  const sheet = createSheet(stops);
  let content!: HTMLDivElement;
  let gesture:
    | {
        id: number;
        y: number;
        time: number;
        speed: number;
        content: boolean;
        capture: HTMLElement;
      }
    | undefined;

  const start = (event: PointerEvent, fromContent = false) => {
    if (gesture || event.button !== 0) {
      return;
    }

    const capture = event.currentTarget as HTMLElement;
    gesture = { id: event.pointerId, y: event.clientY, time: event.timeStamp, speed: 0, content: fromContent, capture };
    // Synthetic story pointers have no native capture; their window events still use the same id guard.
    if (capture.hasPointerCapture(event.pointerId) || event.isTrusted) {
      capture.setPointerCapture(event.pointerId);
    }
  };

  createEventListener(
    window,
    'pointermove',
    (event) => {
      if (!gesture || event.pointerId !== gesture.id) {
        return;
      }

      event.preventDefault();
      let delta = gesture.y - event.clientY;
      if (gesture.content && delta < 0 && content.scrollTop > 0) {
        const consumed = Math.min(content.scrollTop, -delta);
        content.scrollTop -= consumed;
        delta += consumed;
      }

      if (delta > 0 && gesture.content) {
        const expand = Math.min(delta, stops()[2] - sheet.height());
        if (expand > 0) {
          sheet.follow(sheet.height() + expand);
        }

        content.scrollTop += delta - expand;
      } else if (delta !== 0) {
        sheet.follow(sheet.height() + delta);
      }

      gesture.speed = delta / Math.max(1, event.timeStamp - gesture.time);
      gesture.y = event.clientY;
      gesture.time = event.timeStamp;
    },
    { passive: false }
  );

  const end = (event: PointerEvent) => {
    if (!gesture || event.pointerId !== gesture.id) {
      return;
    }

    const previous = gesture;
    gesture = undefined;
    if (sheet.dragging()) {
      sheet.settle(event.type === 'pointercancel' || event.timeStamp - previous.time > 80 ? 0 : previous.speed);
    }

    if (previous.capture.hasPointerCapture(previous.id)) {
      previous.capture.releasePointerCapture(previous.id);
    }
  };
  createEventListener(window, ['pointerup', 'pointercancel'], end);
  onSettled(() => () => {
    const previous = gesture;
    gesture = undefined;
    if (previous?.capture.hasPointerCapture(previous.id)) {
      previous.capture.releasePointerCapture(previous.id);
    }
  });

  return (
    <div class={styles.root}>
      <div class={styles.phone} ref={setPhone}>
        <div data-part="background" class={styles.background}>
          <WirePage lines={4} cards={3} />
          <div class={styles.map}>
            <i />
            <i />
            <i />
          </div>
        </div>
        <section
          data-part="sheet"
          aria-label="Places bottom sheet"
          class={styles.sheet}
          data-dragging={sheet.dragging() ? '' : undefined}
          style={{ height: `${sheet.height()}px` }}
        >
          <header data-part="header" class={styles.header} onPointerDown={(event) => start(event)}>
            <div
              data-part="grabber"
              class={styles.grabber}
              role="slider"
              tabindex={0}
              aria-label="Sheet height"
              aria-valuemin={0}
              aria-valuemax={2}
              aria-valuenow={sheet.index()}
              aria-valuetext={names[sheet.index()]}
              onKeyDown={(event) => {
                const next =
                  event.key === 'ArrowUp'
                    ? sheet.index() + 1
                    : event.key === 'ArrowDown'
                      ? sheet.index() - 1
                      : event.key === 'Home'
                        ? 0
                        : event.key === 'End'
                          ? 2
                          : undefined;
                if (next !== undefined) {
                  event.preventDefault();
                  sheet.to(next);
                }
              }}
            >
              <span />
            </div>
            <div class={styles.title}>
              <WireLabel width="4em" />
              <span data-hint>{names[sheet.index()]}</span>
            </div>
          </header>
          <div
            ref={(element) => {
              content = element;
            }}
            data-part="content"
            class={styles.content}
            tabindex={0}
            role="region"
            aria-label="Scrollable places"
            onPointerDown={(event) => start(event, true)}
            onWheel={(event) => {
              if (sheet.index() !== 2) {
                event.preventDefault();
              }
            }}
          >
            <For each={Array.from({ length: 12 }, (_, index) => index)}>
              {() => (
                <div class={styles.row}>
                  <span class={styles.thumb} />
                  <div>
                    <WireLabel width="3em" />
                    <WireLabel width="5em" />
                  </div>
                </div>
              )}
            </For>
          </div>
        </section>
      </div>
    </div>
  );
}

const names = ['Peek', 'Half', 'Full'];

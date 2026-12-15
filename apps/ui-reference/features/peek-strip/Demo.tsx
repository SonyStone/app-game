import { makeEventListener } from '@solid-primitives/event-listener';
import { createSignal, For, Show } from 'solid-js';
import { createPeekStrip } from './createPeekStrip';
import styles from './Demo.module.css';
import { mergeSimilar } from './mergeSimilar';

/** A compact colour history with an enlarged preview above the pressed segment. */
export default function Demo() {
  const [colors, setColors] = createSignal(initialColors);
  const [current, setCurrent] = createSignal('#556575');
  let strip!: HTMLDivElement;
  const { preview, begin, move, release, cancel, pick } = createPeekStrip({
    items: colors,
    onPick: (color) => {
      setCurrent(color);
      setColors((history) => mergeSimilar(history, color).slice(0, 12));
    }
  });
  const point = (event: PointerEvent) => ({ x: event.clientX, y: event.clientY });
  const bounds = () => strip.getBoundingClientRect();

  makeEventListener(window, 'pointermove', (event) => move(point(event), bounds(), event.pointerId));
  makeEventListener(window, 'pointerup', (event) => release(point(event), bounds(), event.pointerId));
  makeEventListener(window, 'pointercancel', (event) => cancel(event.pointerId));
  makeEventListener(window, 'blur', () => cancel());

  return (
    <div
      class={styles.root}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          cancel();
        }
      }}
    >
      <div class={styles.panel}>
        <div class={styles.currentRow}>
          <span class={styles.current} data-part="current" style={{ background: current() }} />
          <div>
            <small data-hint>Current colour</small>
            <output data-hint aria-live="polite">
              {current()}
            </output>
          </div>
        </div>
        <div class={styles.space} data-part="cancel-zone">
          <span data-hint>Slide away to cancel</span>
        </div>
        <div class={styles.stripWrap}>
          <div
            ref={(element) => {
              strip = element;
            }}
            class={styles.strip}
            data-part="strip"
            role="group"
            tabindex={-1}
            aria-label="Recent colours"
            onPointerDown={(event) => {
              if (event.button === 0 && begin(point(event), bounds(), event.pointerId)) {
                event.preventDefault();
                event.currentTarget.focus({ preventScroll: true });
              }
            }}
          >
            <For each={colors()}>
              {(color, index) => (
                <button
                  type="button"
                  data-part="segment"
                  class={styles.segment}
                  style={{ background: color }}
                  aria-label={`Pick ${color}`}
                  aria-pressed={current() === color ? 'true' : 'false'}
                  data-preview={preview()?.index === index() ? '' : undefined}
                  onClick={(event) => {
                    if (event.detail === 0) {
                      pick(index());
                    }
                  }}
                />
              )}
            </For>
          </div>
          <Show when={preview()}>
            {(value) => (
              <div
                class={styles.preview}
                data-part="preview"
                aria-hidden="true"
                style={{ left: `${((value().index + 0.5) / colors().length) * 100}%`, background: value().item }}
              />
            )}
          </Show>
        </div>
        <p data-hint>Press · slide · lift to pick</p>
      </div>
    </div>
  );
}

const initialColors = [
  '#b85450',
  '#c57d52',
  '#cfab62',
  '#a8af6a',
  '#70927a',
  '#639b9e',
  '#668cba',
  '#7778a8',
  '#a6779e',
  '#bd8997',
  '#a49a8c',
  '#556575'
];

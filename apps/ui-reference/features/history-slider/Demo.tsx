import { createEventListener } from '@solid-primitives/event-listener';
import { createSignal, For, onCleanup, Show } from 'solid-js';
import { createNotchedScrub } from './createNotchedScrub';
import styles from './Demo.module.css';

/** Drawing history with direct notch navigation and ordinary undo/redo commands. */
export default function Demo() {
  const [current, setCurrent] = createSignal(6);
  const [used, setUsed] = createSignal(false);
  const [open, setOpen] = createSignal(false);
  const { position, maximum, fraction, begin, goTo, notchAt, end } = createNotchedScrub({
    count: () => strokes.length + 1,
    current,
    onStep: (delta) => setCurrent((value) => value + delta)
  });
  let track: HTMLDivElement | undefined;
  let thumb: HTMLButtonElement | undefined;
  let pointer: number | undefined;

  const move = (event: PointerEvent) => {
    if (event.pointerId !== pointer || !track) {
      return;
    }

    const rect = track.getBoundingClientRect();
    goTo(notchAt(event.clientX, rect.left, rect.width));
  };
  const release = () => {
    const id = pointer;
    pointer = undefined;
    if (id !== undefined && track?.hasPointerCapture(id)) {
      track.releasePointerCapture(id);
    }
  };
  const finish = () => {
    release();
    end();
  };
  createEventListener(window, 'pointermove', move);
  createEventListener(window, 'pointerup', (event) => {
    if (event.pointerId === pointer) {
      move(event);
      finish();
    }
  });
  createEventListener(window, 'pointercancel', (event) => {
    if (event.pointerId === pointer) {
      finish();
    }
  });
  createEventListener(window, 'blur', finish);
  onCleanup(release);

  return (
    <div class={styles.root}>
      <svg
        data-part="canvas"
        class={styles.canvas}
        viewBox="0 0 300 180"
        role="img"
        aria-label={`Drawing with ${current()} of 6 strokes`}
      >
        <For each={strokes}>
          {(stroke, index) => <path d={stroke} style={{ visibility: current() > index() ? 'visible' : 'hidden' }} />}
        </For>
      </svg>
      <div class={styles.controls}>
        <div class={styles.toolbar}>
          <button
            data-part="undo"
            aria-label="Undo"
            disabled={current() === 0}
            onClick={() => {
              setUsed(true);
              setCurrent((value) => value - 1);
            }}
          >
            ↶
          </button>
          <button
            data-part="redo"
            aria-label="Redo"
            disabled={current() === 6}
            onClick={() => setCurrent((value) => value + 1)}
          >
            ↷
          </button>
          <Show when={used()}>
            <button
              data-part="history"
              aria-label="History"
              aria-expanded={open() ? 'true' : 'false'}
              onClick={() => {
                finish();
                setOpen((value) => !value);
              }}
            >
              ◴
            </button>
          </Show>
          <output data-part="position" data-hint>
            {current()} / 6
          </output>
        </div>
        <Show when={open()}>
          <div
            data-part="track"
            class={styles.track}
            ref={(element) => {
              track = element;
            }}
            onPointerDown={(event) => {
              if (event.button !== 0 || pointer !== undefined) {
                return;
              }

              event.preventDefault();
              pointer = event.pointerId;
              begin();
              track?.setPointerCapture(pointer);
              thumb?.focus({ preventScroll: true });
              move(event);
            }}
            onLostPointerCapture={(event) => {
              if (event.pointerId === pointer) {
                finish();
              }
            }}
          >
            <div class={styles.rail}>
              <For each={Array.from({ length: 7 }, (_, index) => index)}>
                {(notch) => <i data-part="notch" style={{ left: `${(notch / 6) * 100}%` }} />}
              </For>
              <button
                ref={(element) => {
                  thumb = element;
                }}
                data-part="thumb"
                class={styles.thumb}
                role="slider"
                aria-label="History position"
                aria-orientation="horizontal"
                aria-valuemin={0}
                aria-valuemax={maximum()}
                aria-valuenow={position()}
                aria-valuetext={`${position()} of 6 strokes`}
                style={{ left: `${fraction() * 100}%` }}
                onKeyDown={(event) => {
                  const next =
                    event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? maximum()
                        : ['ArrowRight', 'ArrowUp'].includes(event.key)
                          ? position() + 1
                          : ['ArrowLeft', 'ArrowDown'].includes(event.key)
                            ? position() - 1
                            : undefined;
                  if (next !== undefined) {
                    event.preventDefault();
                    begin();
                    goTo(next);
                    end();
                  }
                }}
              />
            </div>
          </div>
        </Show>
        <p class={styles.hint} data-hint>
          {open() ? 'Drag a notch · arrows step through history' : 'Undo once to reveal History'}
        </p>
      </div>
    </div>
  );
}

const strokes = [
  'M65 125 Q55 65 105 55',
  'M105 55 Q140 30 165 65',
  'M165 65 Q220 35 235 100',
  'M235 100 Q240 150 180 140',
  'M180 140 Q135 170 100 135',
  'M100 135 Q85 110 65 125'
];

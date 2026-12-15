import { createEventListener } from '@solid-primitives/event-listener';
import { createSignal, For, onCleanup, Show } from 'solid-js';
import { WireLabel } from '../../src/wire/Wire';
import { createValueLadder, ladderSteps } from './createValueLadder';
import styles from './Demo.module.css';

/** Two bounded fields share a compact inspector; each owns its ladder gesture. */
export default function Demo() {
  return (
    <div class={styles.root} data-part="inspector">
      <section class={styles.panel}>
        <Field label="Position" part="position" initial={24} min={-1000} max={1000} />
        <Field label="Scale" part="scale" initial={1} min={0} max={100} />
        <p data-hint>
          Press number · ↑ coarse · ↓ fine
          <br />
          Slide ↔ · release to keep
          <br />
          Esc restores · arrows step
        </p>
      </section>
    </div>
  );
}

/** Numeric keyboard input plus a primary or middle press ladder for mouse, pen and touch. */
function Field(props: { label: string; part: string; initial: number; min: number; max: number }) {
  const [value, setValue] = createSignal(props.initial);
  const [saved, setSaved] = createSignal(props.initial);
  const { position, row, begin, move, finish, change } = createValueLadder({
    value,
    onInput: setValue,
    onCommit: setSaved,
    min: props.min,
    max: props.max
  });
  let root: HTMLElement;
  let capture: { element: HTMLElement; id: number } | undefined;
  const point = (event: PointerEvent) => {
    const box = root.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const releaseCapture = () => {
    const previous = capture;
    capture = undefined;
    if (previous?.element.hasPointerCapture(previous.id)) {
      previous.element.releasePointerCapture(previous.id);
    }
  };
  const stop = (cancel: boolean) => {
    if (capture) {
      finish(capture.id, cancel);
      releaseCapture();
    }
  };
  createEventListener(window, 'pointermove', (event) => {
    if (capture?.id === event.pointerId) {
      move(point(event), event.pointerId);
    }
  });
  createEventListener(window, 'pointerup', (event) => {
    if (capture?.id === event.pointerId) {
      move(point(event), event.pointerId);
      stop(false);
    }
  });
  createEventListener(window, 'pointercancel', (event) => {
    if (capture?.id === event.pointerId) {
      stop(true);
    }
  });
  createEventListener(window, 'blur', () => stop(true));
  createEventListener(window, 'resize', () => stop(true));
  createEventListener(window, 'keydown', (event) => {
    if (capture && event.key === 'Escape' && event.target instanceof Node && root.contains(event.target)) {
      event.preventDefault();
      stop(true);
    }
  });
  onCleanup(releaseCapture);

  return (
    <label class={styles.field}>
      <span>
        <WireLabel width="3em" />
        <small class={styles.live} data-part="live" data-hint>
          Live {value()}
        </small>
      </span>
      <input
        data-part={props.part}
        type="number"
        step="0.01"
        min={props.min}
        max={props.max}
        value={value()}
        aria-label={props.label}
        onChange={(event) => {
          const next = event.currentTarget.valueAsNumber;
          change(next);
          event.currentTarget.value = String(
            Number.isFinite(next) ? Math.min(props.max, Math.max(props.min, next)) : value()
          );
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            change(value() + (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10 : 1));
          }
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 && event.button !== 1) {
            return;
          }

          root = event.currentTarget.closest<HTMLElement>('[data-part="inspector"]')!;
          if (!begin(point(event), root.getBoundingClientRect(), event.pointerId)) {
            return;
          }

          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          capture = { element: event.currentTarget, id: event.pointerId };
          if (event.isTrusted) {
            event.currentTarget.setPointerCapture(event.pointerId);
          }
        }}
        onLostPointerCapture={(event) => {
          if (capture?.id === event.pointerId) {
            stop(true);
          }
        }}
      />
      <small data-part="saved" data-hint>
        Saved {saved()}
      </small>
      <Show when={position()}>
        {(at) => (
          <div
            class={styles.ladder}
            data-part="ladder"
            aria-hidden="true"
            style={{ left: `${at().x}px`, top: `${at().y}px` }}
          >
            <For each={ladderSteps}>
              {(step, index) => (
                <div
                  data-part={`step-${index()}`}
                  data-active={row() === index() ? 'true' : 'false'}
                  style={{ height: `${at().rowHeight}px` }}
                >
                  {' '}
                  {step}{' '}
                </div>
              )}
            </For>
          </div>
        )}
      </Show>
    </label>
  );
}

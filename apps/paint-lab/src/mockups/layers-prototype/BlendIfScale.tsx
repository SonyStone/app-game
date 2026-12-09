import type { BlendIfRange } from '@app-game/paint/lego/layers-strip';
import { createPressFollower } from '@app-game/paint/lego/layers-strip';
import { Show } from 'solid-js';
import styles from './PrototypeExtension.module.css';

/**
 * Touch-friendly Blend If scale on a light LEGO tile: paired black/white handles split into feathering halves on tap
 * (replacing Photoshop's Alt-drag) and slide smoothly across `0..255`.
 */
export function BlendIfScale(props: { title: string; range: BlendIfRange; onChange: (next: BlendIfRange) => void }) {
  /** Follows a handle's drag on the window, stopped if the popover closes mid-drag. */
  const followPress = createPressFollower();
  let trackRef!: HTMLDivElement;
  const blackSplit = () => props.range[0] !== props.range[1];
  const whiteSplit = () => props.range[2] !== props.range[3];
  /**
   * The press of a paired handle whose click has yet to come. The click that ends a drag splits nothing, and a tap
   * splits the range and layer the handle was pressed on, whatever the popover follows between press and click. A click
   * with no press before it, as the keyboard makes, acts on what the scale shows.
   */
  let press:
    | { kind: 'black' | 'white'; range: BlendIfRange; commit: typeof props.onChange; moved: boolean }
    | undefined;

  const startHandleDrag = (event: PointerEvent, kind: 'black' | 'white', index: 0 | 1 | 2 | 3 | 'pair') => {
    event.stopPropagation();
    event.preventDefault();
    const startX = event.clientX;
    // The drag belongs to the layer and range the handle was pressed on, whatever the popover follows meanwhile.
    const commit = props.onChange;
    let current = props.range;
    const started = { kind, range: current, commit, moved: false };
    press = started;
    const emit = (next: BlendIfRange) => {
      current = next;
      commit(next);
    };
    const pointer = event.pointerId;
    const element = event.currentTarget as Element;
    try {
      element.setPointerCapture(pointer);
    } catch {
      // Unsupported in jsdom.
    }

    const toValue = (clientX: number) => {
      const rect = trackRef.getBoundingClientRect();
      const width = rect.width || 255;
      return Math.max(0, Math.min(255, Math.round(((clientX - rect.left) / width) * 255)));
    };

    const move = (nextEvent: PointerEvent) => {
      if (nextEvent.pointerId !== pointer) {
        return;
      }

      if (Math.abs(nextEvent.clientX - startX) >= 5) {
        started.moved = true;
      }

      if (!started.moved) {
        return;
      }

      const value = toValue(nextEvent.clientX);
      const [b0, b1, w0, w1] = current;
      if (index === 'pair') {
        if (kind === 'black') {
          const clamped = Math.min(w0, value);
          emit([clamped, clamped, w0, w1]);
        } else {
          const clamped = Math.max(b1, value);
          emit([b0, b1, clamped, clamped]);
        }

        return;
      }

      const next: BlendIfRange = [b0, b1, w0, w1];
      if (index === 0) {
        next[0] = Math.min(b1, value);
      } else if (index === 1) {
        next[1] = Math.max(b0, Math.min(w0, value));
      } else if (index === 2) {
        next[2] = Math.max(b1, Math.min(w1, value));
      } else {
        next[3] = Math.max(w0, value);
      }

      emit(next);
    };

    const end = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointer) {
        return;
      }

      stopFollowing();
      if (endEvent.type === 'pointercancel') {
        // No click follows a cancel.
        press = press === started ? undefined : press;
      } else {
        // The click of this press follows the release at once; a release off the handle gets none.
        setTimeout(() => (press = press === started ? undefined : press));
      }
    };

    const stopFollowing = followPress({ move, end });
  };

  /** Splits the paired `kind` handle on a click: the one that follows a press, or a keyboard click on what is shown. */
  const onHandleClick = (kind: 'black' | 'white') => {
    const pressed = press?.kind === kind ? press : undefined;
    if (pressed) {
      press = undefined;
    }

    if (pressed?.moved) {
      return;
    }

    splitHandle(kind, pressed?.range ?? props.range, pressed?.commit ?? props.onChange);
  };

  const splitHandle = (kind: 'black' | 'white', range: BlendIfRange, commit: typeof props.onChange) => {
    const [b0, b1, w0, w1] = range;
    if (kind === 'black') {
      const low = Math.max(0, b0 - 16);
      const high = Math.min(w0, Math.max(low + 24, b1 + 16));
      commit([low, high, w0, w1]);
      return;
    }

    const high = Math.min(255, w1 + 16);
    const low = Math.max(b1, Math.min(high - 24, w0 - 16));
    commit([b0, b1, low, high]);
  };

  return (
    <div class={styles.blendIfCard}>
      <p class={styles.blendIfTitle}>{props.title}</p>
      <div ref={trackRef} class={styles.blendIfTrack}>
        <Show
          when={blackSplit()}
          fallback={
            <button
              type="button"
              class={styles.blendIfHandle}
              aria-label={`${props.title} black handle`}
              style={{ left: `${(props.range[0] / 255) * 100}%` }}
              onPointerDown={(event) => startHandleDrag(event, 'black', 'pair')}
              onClick={() => onHandleClick('black')}
            >
              ◢
            </button>
          }
        >
          <button
            type="button"
            class={styles.blendIfHandle}
            data-split=""
            aria-label={`${props.title} black low`}
            style={{ left: `${(props.range[0] / 255) * 100}%` }}
            onPointerDown={(event) => startHandleDrag(event, 'black', 0)}
          >
            ‹
          </button>
          <button
            type="button"
            class={styles.blendIfHandle}
            data-split=""
            aria-label={`${props.title} black high`}
            style={{ left: `${(props.range[1] / 255) * 100}%` }}
            onPointerDown={(event) => startHandleDrag(event, 'black', 1)}
          >
            ›
          </button>
        </Show>

        <Show
          when={whiteSplit()}
          fallback={
            <button
              type="button"
              class={styles.blendIfHandle}
              data-tone="white"
              aria-label={`${props.title} white handle`}
              style={{ left: `${(props.range[3] / 255) * 100}%` }}
              onPointerDown={(event) => startHandleDrag(event, 'white', 'pair')}
              onClick={() => onHandleClick('white')}
            >
              ◣
            </button>
          }
        >
          <button
            type="button"
            class={styles.blendIfHandle}
            data-tone="white"
            data-split=""
            aria-label={`${props.title} white low`}
            style={{ left: `${(props.range[2] / 255) * 100}%` }}
            onPointerDown={(event) => startHandleDrag(event, 'white', 2)}
          >
            ‹
          </button>
          <button
            type="button"
            class={styles.blendIfHandle}
            data-tone="white"
            data-split=""
            aria-label={`${props.title} white high`}
            style={{ left: `${(props.range[3] / 255) * 100}%` }}
            onPointerDown={(event) => startHandleDrag(event, 'white', 3)}
          >
            ›
          </button>
        </Show>
      </div>
      <div class={styles.blendIfReadout} data-blendif-readout={props.title}>
        <span class={styles.blendIfChip}>
          {props.range[0]} / {props.range[1]}
        </span>
        <span class={styles.blendIfChip}>
          {props.range[2]} / {props.range[3]}
        </span>
      </div>
    </div>
  );
}

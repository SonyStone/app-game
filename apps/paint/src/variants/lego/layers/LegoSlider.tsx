import { createSignal } from 'solid-js';
import { createPressFollower } from './createPressFollower';
import styles from './LayersStrip.module.css';

/**
 * Native LEGO Paint pointer slider tile (`--lego-track`, `--lego-accent` fill, white thumb, readable value chip).
 * Supports both horizontal (main page `Opacity`) and vertical (`Blending` page `Opacity` and the host's sliders)
 * orientations.
 * A drag shows its value as it goes and calls `onChange` once, on release, with the value under the pointer even when
 * that is where the drag began (the layer may have changed meanwhile), so `onChange` drops a value that changes nothing;
 * a cancelled drag calls `onCancel` alone. `onInput` gets every value on the way, for a live preview. An arrow key
 * changes it by a twentieth of the range at once. Values run from `min` to `max`, 0 to 100 percent by default; a range
 * around zero fills from the middle, where its slider rests.
 */
export function LegoSlider(props: {
  label: string;
  value: number;
  vertical?: boolean;
  min?: number;
  max?: number;
  /** Written after the value; a percent sign by default. */
  unit?: string;
  onInput?: (next: number) => void;
  onCancel?: () => void;
  onChange: (next: number) => void;
}) {
  const min = () => props.min ?? 0;
  const max = () => props.max ?? 100;
  const step = () => (max() - min()) / 20;
  /** Where `value` lies on the track, in percent. */
  const place = (value: number) => ((value - min()) / (max() - min())) * 100;
  /** Where the fill starts: at zero, wherever the range has it. */
  const origin = () => place(Math.max(min(), Math.min(max(), 0)));
  let trackRef!: HTMLDivElement;
  /** The value under the pointer during a drag, shown instead of `value` until release. */
  const [draft, setDraft] = createSignal<number>();
  const shown = () => draft() ?? props.value;
  /** Follows the slider's drag on the window, stopped if the popover closes mid-drag. */
  const followPress = createPressFollower();

  const valueAt = (clientX: number, clientY: number) => {
    const rect = trackRef.getBoundingClientRect();
    let fraction: number;
    if (props.vertical) {
      const height = rect.height || 100;
      fraction = 1 - (clientY - rect.top) / height;
    } else {
      const width = rect.width || 100;
      fraction = (clientX - rect.left) / width;
    }

    const value = Math.round(min() + Math.max(0, Math.min(1, fraction)) * (max() - min()));
    // Zero, where nothing changes, takes values close to it.
    return min() < 0 && Math.abs(value) <= (max() - min()) / 100 ? 0 : value;
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) {
      return;
    }

    event.stopPropagation();
    event.preventDefault();
    const pointer = event.pointerId;
    // The whole drag belongs to what the slider showed when it began, whatever the selection does meanwhile: the edit
    // goes to that layer's setter, which compares it with that layer's value at release.
    const { onChange: commit, onInput, onCancel } = props;
    try {
      trackRef.setPointerCapture(pointer);
    } catch {
      // Unsupported in jsdom.
    }

    let latest = valueAt(event.clientX, event.clientY);
    setDraft(latest);
    onInput?.(latest);

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointer) {
        return;
      }

      latest = valueAt(moveEvent.clientX, moveEvent.clientY);
      setDraft(latest);
      onInput?.(latest);
    };

    const onEnd = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointer) {
        return;
      }

      stopFollowing();
      setDraft(undefined);
      if (endEvent.type === 'pointerup') {
        commit(latest);
      } else {
        onCancel?.();
      }
    };

    const stopFollowing = followPress({ move: onMove, end: onEnd });
  };

  return (
    <div
      ref={trackRef}
      class={[styles.legoSlider, props.vertical && styles.legoSliderVertical]}
      role="slider"
      tabindex={0}
      aria-label={props.label}
      aria-valuemin={min()}
      aria-valuemax={max()}
      aria-valuenow={shown()}
      aria-orientation={props.vertical ? 'vertical' : 'horizontal'}
      style={{
        '--fraction': `${place(shown())}%`,
        '--from': `${Math.min(origin(), place(shown()))}%`,
        '--filled': `${Math.abs(place(shown()) - origin())}%`
      }}
      onPointerDown={onPointerDown}
      onKeyDown={(event) => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
          event.preventDefault();
          props.onChange(Math.min(max(), props.value + step()));
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
          event.preventDefault();
          props.onChange(Math.max(min(), props.value - step()));
        }
      }}
    >
      <div class={styles.legoSliderFill} />
      <div class={styles.legoSliderThumb} />
      <div class={styles.legoSliderLabel}>
        <span>{props.label}</span>
        <span class={styles.legoSliderChip}>
          {shown()}
          {props.unit ?? '%'}
        </span>
      </div>
    </div>
  );
}

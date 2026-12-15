import { createEventListener } from '@solid-primitives/event-listener';
import { For, Show, createSignal, onCleanup } from 'solid-js';
import { createPresetGrid } from './createPresetGrid';
import styles from './Demo.module.css';
import { insideGrid, placePresetGrid, type PresetGrid } from './gridGeometry';

/** A compact size control with a live brush preview and a separately saved value. */
export default function Demo() {
  const [saved, setSaved] = createSignal(12);
  const [live, setLive] = createSignal(12);
  const picker = createPresetGrid({
    value: saved,
    onPreview: setLive,
    onPick: (value) => {
      setSaved(value);
      setLive(value);
    }
  });
  let root!: HTMLDivElement;
  let button!: HTMLButtonElement;
  let geometry: PresetGrid | undefined;
  let disposed = false;
  let pointer: number | undefined;
  let hoverPointer: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let suppressClick = false;
  let hoverMode = false;
  const clearTimer = () => clearTimeout(timer);
  const syncClosed = () => {
    // Accessors flush after an event; use the release position to decide in the state machine.
    queueMicrotask(() => {
      if (!disposed && !picker.grid()) {
        geometry = undefined;
        hoverMode = false;
      }
    });
  };
  const cancel = () => {
    clearTimer();
    picker.cancel();
    if (pointer !== undefined && button.hasPointerCapture(pointer)) {
      button.releasePointerCapture(pointer);
    }
    geometry = undefined;
    pointer = undefined;
    hoverMode = false;
  };
  const open = (y: number, mode: 'hover' | 'tap' = 'hover') => {
    const box = root.getBoundingClientRect();
    const trigger = button.getBoundingClientRect();
    const cell = Math.min(36, (box.width - 70) / 7);
    geometry = placePresetGrid({
      presets,
      min: 1,
      max: 100,
      current: saved(),
      right: trigger.left - box.left - 8,
      y: y - box.top,
      viewport: { width: box.width, height: box.height },
      cellWidth: cell,
      cellHeight: box.height < 360 ? 33 : 42
    });
    hoverMode = mode === 'hover';
    picker.open(geometry, mode);
  };
  const local = (event: PointerEvent) => {
    const box = root.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const press = (event: PointerEvent) => {
    event.preventDefault();
    clearTimer();
    const at = local(event);
    if (picker.press(at.x, at.y, event.pointerId, event.pointerType)) {
      pointer = event.pointerId;
      if (event.isTrusted) {
        button.focus({ preventScroll: true });
      }
      hoverMode = false;
      button.setPointerCapture(event.pointerId);
    }
  };
  createEventListener(
    window,
    'pointerdown',
    (event) => {
      if (!geometry) {
        return;
      }
      // Synthetic stories in other tiles are independent. Real outside presses still dismiss this popup.
      if (!event.isTrusted && !root.contains(event.target as Node)) {
        return;
      }
      event.preventDefault();
      if (!root.contains(event.target as Node)) {
        event.stopPropagation();
      }
      suppressClick = true;
      if (pointer !== undefined) {
        return;
      }
      const at = local(event);
      if (event.button !== 0 || (!button.contains(event.target as Node) && !insideGrid(geometry, at.x, at.y))) {
        cancel();
      } else {
        press(event);
      }
    },
    { capture: true }
  );
  createEventListener(
    window,
    'click',
    (event) => {
      if (suppressClick && (event.isTrusted || root.contains(event.target as Node))) {
        event.preventDefault();
        event.stopPropagation();
        suppressClick = false;
      }
    },
    { capture: true }
  );
  createEventListener(window, 'pointermove', (event) => {
    if (!geometry || (pointer !== undefined ? pointer !== event.pointerId : hoverPointer !== event.pointerId)) {
      return;
    }
    const at = local(event);
    picker.move(at.x, at.y, event.pointerId);
    if (hoverMode) {
      const trigger = button.getBoundingClientRect();
      const box = root.getBoundingClientRect();
      const reachable =
        at.x >= geometry.left - 16 &&
        event.clientX <= trigger.right + 16 &&
        at.y >= Math.min(geometry.top, trigger.top - box.top) - 16 &&
        at.y <= Math.max(geometry.top + geometry.height, trigger.bottom - box.top) + 16;
      if (!reachable) {
        cancel();
      }
    }
  });
  createEventListener(window, 'pointerup', (event) => {
    if (event.pointerId !== pointer) {
      return;
    }
    const at = local(event);
    picker.release(at.x, at.y, event.pointerId);
    if (button.hasPointerCapture(event.pointerId)) {
      button.releasePointerCapture(event.pointerId);
    }
    pointer = undefined;
    syncClosed();
  });
  createEventListener(window, 'pointercancel', (event) => {
    if (event.pointerId === pointer) {
      cancel();
    }
  });
  createEventListener(window, 'pointerout', (event) => {
    if (hoverMode && event.pointerId === hoverPointer && event.relatedTarget === null) {
      cancel();
    }
  });
  createEventListener(window, 'blur', cancel);
  createEventListener(window, 'keydown', (event) => {
    if (geometry && event.key === 'Escape' && (event.isTrusted || root.contains(event.target as Node))) {
      event.preventDefault();
      cancel();
    }
  });
  onCleanup(() => {
    disposed = true;
    clearTimer();
    if (pointer !== undefined && button.hasPointerCapture(pointer)) {
      button.releasePointerCapture(pointer);
    }
    geometry = undefined;
    pointer = undefined;
  });

  return (
    <div
      ref={(element) => (root = element)}
      class={styles.root}
      data-part="workspace"
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === 'Escape' || (geometry && event.key === 'Tab')) {
          cancel();
        } else if (['Enter', ' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
          event.preventDefault();
          if (!geometry) {
            open(button.getBoundingClientRect().top + button.offsetHeight / 2, 'tap');
          } else if (event.key === 'Enter' || event.key === ' ') {
            picker.commit();
            geometry = undefined;
          } else {
            picker.step(
              event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' ? -7 : 7
            );
          }
        }
      }}
    >
      <div class={styles.sample} data-part="preview">
        <i style={{ width: `${live()}px`, height: `${live()}px` }} />
      </div>
      <button
        ref={(element) => (button = element)}
        class={styles.trigger}
        data-part="value"
        aria-label="Brush size"
        aria-haspopup="dialog"
        aria-expanded={picker.grid() ? 'true' : 'false'}
        onPointerDown={(event) => {
          if (event.button === 0 && !geometry) {
            suppressClick = true;
            open(event.clientY);
            press(event);
          }
        }}
        onPointerEnter={(event) => {
          if (geometry || event.buttons || event.pointerType === 'touch') {
            return;
          }
          hoverPointer = event.pointerId;
          const y = event.clientY;
          clearTimer();
          timer = setTimeout(() => open(y), event.pointerType === 'pen' ? 0 : 250);
        }}
        onPointerLeave={clearTimer}
      >
        {format(live())}
        <small data-hint>px</small>
      </button>
      <output class={styles.saved} data-part="saved" data-hint aria-live="polite">
        Saved {format(saved())} px
      </output>
      <p class={styles.hint} data-hint>
        Press, slide, lift
        <br />
        Or tap, then tap · Esc restores
      </p>
      <Show when={picker.grid()}>
        {(grid) => (
          <div
            class={styles.popup}
            data-part="grid"
            role="dialog"
            aria-label="Size presets"
            style={{ left: `${grid().left}px`, top: `${grid().top}px`, width: `${grid().width}px` }}
          >
            <div class={styles.heading}>
              {format(live())} <small data-hint>px · Point to preview</small>
            </div>
            <div
              class={styles.cells}
              style={{
                'grid-template-columns': `repeat(7, ${grid().cellWidth}px)`,
                'grid-auto-rows': `${grid().cellHeight}px`
              }}
            >
              <For each={grid().presets}>
                {(value, index) => (
                  <div
                    data-part="preset"
                    class={styles.cell}
                    data-active={picker.pick()?.index === index() ? '' : undefined}
                  >
                    <i
                      style={{
                        width: `${Math.min(15, Math.max(2, value))}px`,
                        height: `${Math.min(15, Math.max(2, value))}px`
                      }}
                    />
                    <span>{value}</span>
                  </div>
                )}
              </For>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
}

const presets = [1, 2, 3, 4, 6, 8, 12, 16, 20, 25, 32, 40, 50, 64, 70, 75, 80, 85, 90, 95, 100];
function format(value: number) {
  return `${Math.round(value * 10) / 10}`;
}

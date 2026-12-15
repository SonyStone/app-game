import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createSignal, For, onCleanup, untrack } from 'solid-js';
import { WirePage } from '../../src/wire/Wire';
import { createFanGesture, type FanGesture } from './createFanGesture';
import styles from './Demo.module.css';
import { fanLayout } from './fanLayout';
import { inwardAngle, placementAt, placementPoint, type Point } from './placement';
import { scrubValue } from './scrub';

/** A movable command disc with an adaptive fan and hold-to-scrub brush controls. */
export default function Demo() {
  const [surface, setSurface] = createSignal<HTMLDivElement>();
  const size = createElementSize(surface);
  const view = () => ({ width: size.width ?? 240, height: size.height ?? 240 });
  const [placement, setPlacement] = createSignal({ x: 0, y: 0.5 });
  const center = () => placementPoint(placement(), view());
  const [open, setOpen] = createSignal(false);
  const [mode, setMode] = createSignal<FanGesture>();
  const [brush, setBrush] = createSignal({ size: 16, opacity: 0.7 });
  const [chosen, setChosen] = createSignal('Brush');
  let trigger!: HTMLButtonElement;
  let pointer: number | undefined;
  let fromCenter: Point = { x: 0, y: 0 };
  let fromBrush = untrack(brush);
  let fromPlacement = untrack(placement);
  const actions = ['Undo', 'Brush', 'Erase', 'Redo'];
  const layout = () =>
    fanLayout(center(), inwardAngle(center(), view()), view(), [
      { count: 4, item: 44, spacing: 50, spread: 'full', minRadius: 76, gap: 0 }
    ])[0]!.points;
  const close = () => {
    setOpen(false);
    trigger.focus({ preventScroll: true });
  };
  const { down, move, up } = createFanGesture({
    tap: () => setOpen((value) => !value),
    change: (next) => {
      setMode(next);
      if (next && next !== 'pending') {
        setOpen(false);
      }
    },
    carry: (offset) => setPlacement(placementAt({ x: fromCenter.x + offset.x, y: fromCenter.y + offset.y }, view())),
    scrub: (axis, offset, start) => {
      const vertical = axis === 'size';
      const value = scrubValue({
        start: fromBrush[axis],
        min: vertical ? 1 : 0,
        max: vertical ? 128 : 1,
        travel: vertical ? -offset.y : offset.x,
        room: vertical
          ? { more: start.y, less: view().height - start.y }
          : { more: view().width - start.x, less: start.x },
        pixelsPerUnit: vertical ? 36 : 160,
        scale: vertical ? 'log' : 'linear'
      });
      setBrush((previous) => ({ ...previous, [axis]: value }));
    },
    finish: (cancelled) => {
      if (cancelled) {
        setPlacement(fromPlacement);
        setBrush(fromBrush);
      }
    }
  });
  const local = (event: PointerEvent) => {
    const box = surface()!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const release = () => {
    const id = pointer;
    pointer = undefined;
    if (id !== undefined && trigger.hasPointerCapture(id)) {
      trigger.releasePointerCapture(id);
    }
  };
  onCleanup(release);
  createEventListener(window, 'pointermove', (event) => {
    if (event.pointerId === pointer) {
      move(event.pointerId, local(event));
    }
  });
  createEventListener(window, ['pointerup', 'pointercancel'], (event) => {
    if (event.pointerId === pointer) {
      up(event.pointerId, event.type === 'pointercancel');
      release();
    }
  });

  return (
    <div
      ref={setSurface}
      class={styles.surface}
      data-part="surface"
      data-open={open() ? '' : undefined}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          if (pointer !== undefined) {
            up(pointer, true);
            release();
          }
          close();
        }
      }}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          setOpen(false);
        }
      }}
    >
      <div class={styles.page}>
        <WirePage lines={3} cards={2} />
      </div>
      <div class={styles.hint} data-hint>
        Tap tools · Drag to move
        <br />
        Hold, then slide ↑ size / ↔ opacity
      </div>
      <div
        class={styles.fan}
        data-part="fan"
        data-open={open() ? '' : undefined}
        inert={!open()}
        role="group"
        aria-label="Quick tools"
      >
        <For each={actions}>
          {(action, index) => (
            <button
              type="button"
              class={styles.item}
              data-part="item"
              aria-label={action}
              style={{
                left: `${open() ? layout()[index()]!.x : center().x}px`,
                top: `${open() ? layout()[index()]!.y : center().y}px`
              }}
              onClick={() => {
                setChosen(action);
                close();
              }}
            >
              {action}
            </button>
          )}
        </For>
      </div>
      <button
        ref={(element) => {
          trigger = element;
        }}
        type="button"
        class={styles.pebble}
        data-part="pebble"
        aria-label="Quick tools; drag to move; hold to scrub"
        aria-expanded={open() ? 'true' : 'false'}
        style={{ left: `${center().x}px`, top: `${center().y}px` }}
        onContextMenu={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          if (event.button !== 0 || pointer !== undefined) {
            return;
          }
          event.preventDefault();
          trigger.focus({ preventScroll: true });
          fromCenter = center();
          fromBrush = brush();
          fromPlacement = placement();
          if (down(event.pointerId, local(event))) {
            pointer = event.pointerId;
            // Scripted pointers do not participate in native capture.
            if (event.isTrusted) {
              trigger.setPointerCapture(event.pointerId);
            }
          }
        }}
        onLostPointerCapture={(event) => {
          if (event.pointerId === pointer) {
            up(event.pointerId, true);
            release();
          }
        }}
        onClick={(event) => {
          if (event.detail === 0) {
            setOpen((value) => !value);
          }
        }}
        onKeyDown={(event) => {
          if (event.key.startsWith('Arrow')) {
            event.preventDefault();
            const delta = event.shiftKey ? 0.1 : 0.03;
            setPlacement(
              placementAt(
                {
                  x:
                    center().x +
                    (event.key === 'ArrowRight'
                      ? delta * view().width
                      : event.key === 'ArrowLeft'
                        ? -delta * view().width
                        : 0),
                  y:
                    center().y +
                    (event.key === 'ArrowDown'
                      ? delta * view().height
                      : event.key === 'ArrowUp'
                        ? -delta * view().height
                        : 0)
                },
                view()
              )
            );
          }
        }}
      >
        {open() ? '×' : '•••'}
      </button>
      <div class={styles.readout} data-part="readout" data-hint aria-live="polite">
        {mode() === 'adjust' ? 'Slide to adjust' : mode() === 'carry' ? 'Moving' : chosen()} ·{' '}
        {Math.round(brush().size)} px · {Math.round(brush().opacity * 100)}%
      </div>
      <div class={styles.values} data-hint>
        <label>
          Size
          <input
            aria-label="Brush size"
            type="range"
            min="1"
            max="128"
            value={brush().size}
            onInput={(event) => setBrush((value) => ({ ...value, size: +event.currentTarget.value }))}
          />
        </label>
        <label>
          Opacity
          <input
            aria-label="Brush opacity"
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={brush().opacity}
            onInput={(event) => setBrush((value) => ({ ...value, opacity: +event.currentTarget.value }))}
          />
        </label>
      </div>
    </div>
  );
}

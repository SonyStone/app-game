import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createMemo, createSignal, createUniqueId, onCleanup } from 'solid-js';
import { WireLabel } from '../../src/wire/Wire';
import styles from './Demo.module.css';
import { placePopover, type PopoverSide } from './placePopover';

/** A movable anchor and measured popover constrained to the local demo viewport. */
export default function Demo() {
  const [arena, setArena] = createSignal<HTMLDivElement>();
  const [card, setCard] = createSignal<HTMLDivElement>();
  const bounds = createElementSize(arena);
  const cardSize = createElementSize(card);
  const [point, setPoint] = createSignal({ x: 0.5, y: 0.4 });
  const [side, setSide] = createSignal<PopoverSide>('bottom');
  const [open, setOpen] = createSignal(true);
  const id = createUniqueId();
  const anchor = createMemo(() => ({
    x: Math.max(0, (bounds.width ?? 240) - 48) * point().x,
    y: Math.max(0, (bounds.height ?? 200) - 32) * point().y,
    width: 48,
    height: 32
  }));
  const placement = createMemo(() =>
    placePopover({
      anchor: anchor(),
      card: { width: cardSize.width ?? 136, height: cardSize.height ?? 86 },
      viewport: {
        x: 8,
        y: 8,
        width: Math.max(0, (bounds.width ?? 240) - 16),
        height: Math.max(0, (bounds.height ?? 200) - 16)
      },
      side: side(),
      gap: 12,
      radius: 12,
      arrow: 16
    })
  );
  let drag: { id: number; dx: number; dy: number; element: HTMLButtonElement } | undefined;

  function release() {
    const active = drag;
    drag = undefined;
    if (active?.element.hasPointerCapture(active.id)) {
      active.element.releasePointerCapture(active.id);
    }
  }

  function move(event: PointerEvent) {
    const rect = arena()?.getBoundingClientRect();
    if (!drag || event.pointerId !== drag.id || !rect) {
      return;
    }

    setPoint({
      x: fraction(event.clientX - rect.left - drag.dx, rect.width - 48),
      y: fraction(event.clientY - rect.top - drag.dy, rect.height - 32)
    });
  }

  createEventListener(window, 'pointermove', move);
  createEventListener(window, ['pointerup', 'pointercancel'], (event) => {
    if (event.pointerId === drag?.id) {
      release();
    }
  });
  createEventListener(window, 'blur', release);
  onCleanup(release);

  return (
    <div class={styles.root}>
      <label class={styles.toolbar} data-hint>
        Prefer
        <select
          aria-label="Preferred popover side"
          data-part="side"
          value={side()}
          onChange={(event) => setSide(event.currentTarget.value as PopoverSide)}
        >
          <option value="bottom">Below</option>
          <option value="top">Above</option>
          <option value="right">Right</option>
          <option value="left">Left</option>
        </select>
        <span>Drag the grip</span>
      </label>
      <div
        class={styles.arena}
        ref={setArena}
        data-part="viewport"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setOpen(false);
          }
        }}
      >
        <div class={styles.anchor} data-part="anchor" style={{ left: `${anchor().x}px`, top: `${anchor().y}px` }}>
          <button
            class={styles.grip}
            data-part="grip"
            aria-label="Move anchor with arrow keys or drag"
            onPointerDown={(event) => {
              if (event.button !== 0 || drag) {
                return;
              }

              const rect = arena()!.getBoundingClientRect();
              drag = {
                id: event.pointerId,
                dx: event.clientX - rect.left - anchor().x,
                dy: event.clientY - rect.top - anchor().y,
                element: event.currentTarget
              };
              event.preventDefault();
              event.currentTarget.focus({ preventScroll: true });
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onLostPointerCapture={release}
            onKeyDown={(event) => {
              const step = event.shiftKey ? 0.1 : 0.025;
              const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[
                event.key
              ];
              if (delta) {
                event.preventDefault();
                setPoint((value) => ({
                  x: Math.max(0, Math.min(1, value.x + delta[0]!)),
                  y: Math.max(0, Math.min(1, value.y + delta[1]!))
                }));
              }
            }}
          >
            ⠿
          </button>
          <button
            class={styles.trigger}
            aria-label="Anchor"
            title="Anchor"
            aria-expanded={open() ? 'true' : 'false'}
            aria-controls={id}
            onClick={() => setOpen((value) => !value)}
          >
            <span aria-hidden="true">●</span>
          </button>
        </div>
        <div
          ref={setCard}
          id={id}
          class={styles.card}
          data-part="card"
          data-side={placement().side}
          hidden={!open()}
          role="region"
          aria-label="Anchor details"
          style={{ left: `${placement().x}px`, top: `${placement().y}px`, '--arrow': `${placement().arrowOffset}px` }}
        >
          <span class={styles.arrow} data-part="arrow" aria-hidden="true" />
          <WireLabel width="45%" />
          <WireLabel width="85%" />
          <WireLabel width="60%" />
          <small data-hint>Arrow {Math.round(placement().arrowOffset)} px</small>
        </div>
      </div>
    </div>
  );
}

function fraction(value: number, extent: number) {
  return extent > 0 ? Math.max(0, Math.min(1, value / extent)) : 0;
}

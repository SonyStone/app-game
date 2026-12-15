import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import { createColorWheel } from './createColorWheel';
import styles from './Demo.module.css';
import { paintWheel } from './paintWheel';
import { hitWheel, pointFromSv, type Point } from './triangleGeometry';
import { maxMaskCorners, toDisk } from './wheelGeometry';

/** The colour the demo starts with. */
const initialColor = '#c17c42';

/** Canvas colour control with a rotating HSV triangle and editable OKLCH mask. */
export default function Demo() {
  const [hex, setHex] = createSignal(initialColor);
  const [settled, setSettled] = createSignal(initialColor);
  const picker = createColorWheel({ color: hex, onChange: setHex, onSettle: () => setSettled(hex()) });
  const [canvas, setCanvas] = createSignal<HTMLCanvasElement>();
  const dimensions = createElementSize(canvas);
  let overlay!: SVGSVGElement;
  let field: HTMLCanvasElement | undefined;
  let fieldKey = '';
  let frame: number | undefined;
  let drag: { id: number; part: 'ring' | 'triangle' | 'disk' | 'corner'; index: number } | undefined;
  let lastTap = { index: -1, time: -Infinity };
  let keyboardDirty = false;
  const path = () =>
    `M ${picker
      .mask()
      .map((p) => `${p.x * 84} ${p.y * 84}`)
      .join(' L ')} Z`;
  const thumb = () =>
    picker.mode() === 'triangle'
      ? pointFromSv(picker.hsv().s, picker.hsv().v, picker.hsv().h, 84)
      : scale(toDisk(picker.wheel()));
  const ringThumb = () => scale(toDisk({ h: picker.hsv().h, s: 99 / 84 }));
  const local = (event: PointerEvent): Point => {
    const box = overlay.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) / box.width - 0.5) * 240,
      y: ((event.clientY - box.top) / box.height - 0.5) * 240
    };
  };
  const apply = (point: Point) => {
    if (!drag) {
      return;
    }

    if (drag.part === 'ring') {
      picker.pickRing(point);
    } else if (drag.part === 'triangle') {
      picker.pickTriangle(point);
    } else if (drag.part === 'disk') {
      picker.pickDisk({ x: point.x / 84, y: point.y / 84 });
    } else {
      picker.moveCorner(drag.index, { x: point.x / 84, y: point.y / 84 });
    }
  };
  const finish = () => {
    const previous = drag;
    drag = undefined;
    if (previous && overlay.hasPointerCapture(previous.id)) {
      overlay.releasePointerCapture(previous.id);
    }

    if (previous) {
      picker.settle();
    }
  };
  const start = (event: PointerEvent) => {
    if (drag || event.button !== 0) {
      return;
    }

    const point = local(event);
    const target = event.target as Element;
    const corner = target.closest('[data-corner]');
    const edge = target.closest('[data-edge]');
    let part: 'ring' | 'triangle' | 'disk' | 'corner' | undefined;
    let index = -1;
    if (picker.mode() === 'disk' && (corner || edge)) {
      index = Number((corner ?? edge)!.getAttribute(corner ? 'data-corner' : 'data-edge'));
      if (corner && lastTap.index === index && event.timeStamp - lastTap.time < 350) {
        picker.removeCorner(index);
        lastTap = { index: -1, time: -Infinity };
        picker.settle();
        return;
      }

      lastTap = { index, time: event.timeStamp };
      if (edge) {
        picker.insertCorner(index, { x: point.x / 84, y: point.y / 84 });
        index++;
      }

      part = 'corner';
    } else {
      part =
        picker.mode() === 'triangle'
          ? hitWheel(point, picker.hsv().h)
          : Math.hypot(point.x, point.y) <= 84
            ? 'disk'
            : undefined;
    }

    if (!part) {
      return;
    }

    event.preventDefault();
    (target.closest('[tabindex]') as SVGElement | null)?.focus();
    drag = { id: event.pointerId, part, index };
    if (event.isTrusted) {
      overlay.setPointerCapture(event.pointerId);
    }

    // Insertion already places the new corner. A second write in this event would use the pre-insertion mask.
    if (!edge) {
      apply(point);
    }
  };
  createEventListener(window, 'pointermove', (event) => {
    if (drag?.id === event.pointerId) {
      apply(local(event));
    }
  });
  createEventListener(window, 'pointerup', (event) => {
    if (drag?.id === event.pointerId) {
      finish();
    }
  });
  createEventListener(window, 'pointercancel', (event) => {
    if (drag?.id === event.pointerId) {
      finish();
    }
  });
  createEventListener(window, 'blur', finish);
  createEffect(
    () => ({
      mode: picker.mode(),
      hue: picker.hsv().h,
      l: picker.wheel().l,
      width: dimensions.width,
      height: dimensions.height
    }),
    () => {
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        const target = canvas();
        if (!target) {
          return;
        }

        const key = picker.mode() === 'triangle' ? `triangle:${picker.hsv().h}` : `disk:${picker.wheel().l}`;
        if (!field || key !== fieldKey) {
          field = document.createElement('canvas');
          paintWheel(field, picker.mode(), picker.hsv().h, picker.wheel().l);
          fieldKey = key;
        }

        const side = Math.max(1, Math.round((dimensions.width ?? 240) * window.devicePixelRatio));
        target.width = side;
        target.height = side;
        const context = target.getContext('2d')!;
        context.clearRect(0, 0, side, side);
        context.drawImage(field, side / 24, side / 24, (side * 22) / 24, (side * 22) / 24);
      });
    }
  );
  onCleanup(() => {
    if (frame !== undefined) {
      cancelAnimationFrame(frame);
    }

    const previous = drag;
    drag = undefined;
    if (previous && overlay.hasPointerCapture(previous.id)) {
      overlay.releasePointerCapture(previous.id);
    }
  });
  const key = (event: KeyboardEvent, part: 'ring' | 'triangle' | 'disk') => {
    if (picker.step(part, event.key, event.shiftKey)) {
      event.preventDefault();
      keyboardDirty = true;
    }
  };
  const settleKeyboard = () => {
    if (keyboardDirty) {
      keyboardDirty = false;
      picker.settle();
    }
  };

  return (
    <div class={styles.root}>
      <div class={styles.window}>
        <div class={styles.content}>
          <div class={styles.toolbar}>
            <button
              aria-label="HSV triangle"
              data-part="triangle-mode"
              aria-pressed={picker.mode() === 'triangle' ? 'true' : 'false'}
              onClick={() => picker.setMode('triangle')}
            >
              △
            </button>
            <button
              aria-label="Gamut mask"
              data-part="disk-mode"
              aria-pressed={picker.mode() === 'disk' ? 'true' : 'false'}
              onClick={() => picker.setMode('disk')}
            >
              ⬡
            </button>
          </div>
          <div class={styles.wheel} data-part="wheel">
            <canvas ref={setCanvas} aria-hidden="true" />
            <svg
              ref={(element) => {
                overlay = element;
              }}
              viewBox="-120 -120 240 240"
              onPointerDown={start}
              onLostPointerCapture={(event) => {
                if (drag?.id === event.pointerId) {
                  finish();
                }
              }}
            >
              <Show when={picker.mode() === 'triangle'}>
                <circle
                  data-part="hue-ring"
                  class={styles.ringHit}
                  r="99"
                  fill="none"
                  stroke="transparent"
                  stroke-width="22"
                  role="slider"
                  tabindex="0"
                  aria-label="Hue"
                  aria-valuemin="0"
                  aria-valuemax="359"
                  aria-valuenow={Math.round(picker.hsv().h)}
                  onKeyDown={(event) => key(event, 'ring')}
                  onKeyUp={settleKeyboard}
                  onBlur={settleKeyboard}
                />
                <circle class={styles.marker} cx={ringThumb().x} cy={ringThumb().y} r="6" />
              </Show>
              <Show when={picker.mode() === 'disk'}>
                <path
                  data-part="mask"
                  d={`M 0 -84 A 84 84 0 1 0 0 84 A 84 84 0 1 0 0 -84 Z ${path()}`}
                  fill-rule="evenodd"
                  class={styles.outside}
                />
                <path d={path()} class={styles.mask} />
                <For each={Array.from({ length: picker.mask().length }, (_, index) => index)}>
                  {(index) => {
                    const corner = () => picker.mask()[index]!;
                    return (
                      <g>
                        <rect
                          data-part="corner"
                          data-corner={index}
                          x={corner().x * 84 - 5}
                          y={corner().y * 84 - 5}
                          width="10"
                          height="10"
                          class={styles.handle}
                          tabindex="0"
                          role="button"
                          aria-label={`Mask corner ${index + 1}. Arrows move, Delete removes.`}
                          onKeyDown={(event) => {
                            const delta = {
                              ArrowLeft: [-0.02, 0],
                              ArrowRight: [0.02, 0],
                              ArrowUp: [0, -0.02],
                              ArrowDown: [0, 0.02]
                            }[event.key];
                            if (delta) {
                              event.preventDefault();
                              picker.moveCorner(index, { x: corner().x + delta[0]!, y: corner().y + delta[1]! });
                              keyboardDirty = true;
                            } else if (event.key === 'Delete' || event.key === 'Backspace') {
                              event.preventDefault();
                              picker.removeCorner(index);
                              picker.settle();
                            }
                          }}
                          onKeyUp={settleKeyboard}
                          onBlur={settleKeyboard}
                        />
                        <Show when={picker.mask().length < maxMaskCorners}>
                          <circle
                            data-part="edge"
                            data-edge={index}
                            cx={(corner().x + picker.mask()[(index + 1) % picker.mask().length]!.x) * 42}
                            cy={(corner().y + picker.mask()[(index + 1) % picker.mask().length]!.y) * 42}
                            r="4"
                            class={styles.handle}
                            tabindex="0"
                            role="button"
                            aria-label={`Insert corner after ${index + 1}`}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                const next = picker.mask()[(index + 1) % picker.mask().length]!;
                                picker.insertCorner(index, {
                                  x: (corner().x + next.x) / 2,
                                  y: (corner().y + next.y) / 2
                                });
                                picker.settle();
                              }
                            }}
                          />
                        </Show>
                      </g>
                    );
                  }}
                </For>
                <Show when={picker.requested()}>
                  {(point) => (
                    <circle
                      data-part="requested"
                      cx={point().x * 84}
                      cy={point().y * 84}
                      r="4"
                      class={styles.requested}
                    />
                  )}
                </Show>
              </Show>
              <circle
                data-part="selection"
                cx={thumb().x}
                cy={thumb().y}
                r="6"
                class={styles.marker}
                tabindex="0"
                role="slider"
                aria-label={picker.mode() === 'triangle' ? 'Saturation and brightness' : 'Hue and saturation'}
                aria-valuemin="0"
                aria-valuemax="100"
                aria-valuenow={Math.round((picker.mode() === 'triangle' ? picker.hsv().v : picker.wheel().s) * 100)}
                aria-valuetext={
                  picker.mode() === 'triangle'
                    ? `Saturation ${Math.round(picker.hsv().s * 100)}%, brightness ${Math.round(picker.hsv().v * 100)}%`
                    : `Hue ${Math.round(picker.wheel().h)}°, saturation ${Math.round(picker.wheel().s * 100)}%`
                }
                onKeyDown={(event) => key(event, picker.mode())}
                onKeyUp={settleKeyboard}
                onBlur={settleKeyboard}
              />
            </svg>
          </div>
          <div class={styles.readout} data-part="readout" data-hint>
            <span>Live {hex()}</span>
            <span>Set {settled()}</span>
          </div>
          <p class={styles.hint} data-hint>
            {picker.mode() === 'triangle'
              ? 'Turn hue · pick saturation + value'
              : 'Drag corners · edge dots add · double-tap removes'}
          </p>
        </div>
      </div>
    </div>
  );
}

function scale(point: Point): Point {
  return { x: point.x * 84, y: point.y * 84 };
}

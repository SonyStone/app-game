import { createEventListener } from '@solid-primitives/event-listener';
import { createSignal, createUniqueId, For, Show } from 'solid-js';
import { WireLabel } from '../../src/wire/Wire';
import { hslToRgb, hsvToRgb, rgbToHex } from './conversions';
import { createColorModel } from './createColorModel';
import { createTrack } from './createTrack';
import styles from './Demo.module.css';

/** A contained colour popover with a single commit per opening and an Escape rollback. */
export default function Demo() {
  const [open, setOpen] = createSignal(false);
  const [saved, setSaved] = createSignal('#6688aa');
  const [space, setSpace] = createSignal<'rgb' | 'hsv' | 'hsl'>('rgb');
  const color = createColorModel({ initial: '#6688aa', onCommit: setSaved });
  const id = createUniqueId();
  let root: HTMLDivElement | undefined;
  let trigger: HTMLButtonElement | undefined;
  let square: HTMLDivElement | undefined;
  const squareTrack = createTrack({
    square: true,
    value: () => ({ x: color.hsv().s, y: color.hsv().v }),
    onInput: ({ x, y }) => color.setHsv({ ...color.hsv(), s: x, v: y ?? 0 })
  });
  const hueTrack = createTrack({
    value: () => ({ x: color.hsv().h / 360 }),
    onInput: ({ x }) => color.setHsv({ ...color.hsv(), h: x * 360 })
  });

  function close(cancel = false, focus = true) {
    if (!open()) {
      return;
    }

    if (cancel) {
      color.cancel();
    } else {
      color.commit();
    }

    setOpen(false);

    if (focus) {
      trigger?.focus({ preventScroll: true });
    }
  }

  createEventListener(
    () => (open() ? window : undefined),
    'pointerdown',
    (event) => {
      if (event.isTrusted && !root?.contains(event.target as Node)) {
        close(false, false);
      }
    }
  );

  const channel = (index: number) => {
    const model = space();
    const value = model === 'rgb' ? color.rgb() : model === 'hsv' ? color.hsv() : color.hsl();
    const key = (model === 'rgb' ? ['r', 'g', 'b'] : model === 'hsv' ? ['h', 's', 'v'] : ['h', 's', 'l'])[index]!;
    const max = model === 'rgb' ? 255 : index === 0 ? 360 : 100;
    const fraction = model !== 'rgb' && index !== 0;
    const current = Number(value[key as keyof typeof value]) * (fraction ? 100 : 1);
    const apply = (number: number) => {
      const next = { ...value, [key]: number / (fraction ? 100 : 1) };

      if (model === 'rgb') {
        color.setRgb(next as ReturnType<typeof color.rgb>);
      } else if (model === 'hsv') {
        color.setHsv(next as ReturnType<typeof color.hsv>);
      } else {
        color.setHsl(next as ReturnType<typeof color.hsl>);
      }
    };
    const at = (ratio: number) => {
      const next = { ...value, [key]: (ratio * max) / (fraction ? 100 : 1) };
      return rgbToHex(
        model === 'rgb'
          ? (next as ReturnType<typeof color.rgb>)
          : model === 'hsv'
            ? hsvToRgb(next as ReturnType<typeof color.hsv>)
            : hslToRgb(next as ReturnType<typeof color.hsl>)
      );
    };
    const background = key === 'h' ? hueGradient : `linear-gradient(to right, ${at(0)}, ${at(0.5)}, ${at(1)})`;
    return { key, max, current, apply, background };
  };

  return (
    <div
      ref={(element) => (root = element)}
      class={styles.root}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open()) {
          event.preventDefault();
          event.stopPropagation();
          close(true);
        }
      }}
    >
      <header>
        <button
          ref={(element) => (trigger = element)}
          data-part="trigger"
          aria-label="Choose colour"
          aria-expanded={open() ? 'true' : 'false'}
          aria-controls={id}
          onClick={() => {
            if (open()) {
              close();
            } else {
              color.begin();
              setOpen(true);
              queueMicrotask(() => square?.focus({ preventScroll: true }));
            }
          }}
        >
          <i style={{ background: color.hex() }} />
        </button>
      </header>
      <div class={styles.backdrop}>
        <WireLabel width="60%" />
        <span data-hint>
          Saved <output data-part="saved">{saved()}</output>
        </span>
      </div>
      <Show when={open()}>
        <section id={id} role="dialog" aria-label="Colour picker" class={styles.popup} data-part="popup">
          <div
            ref={(element) => (square = element)}
            {...squareTrack}
            class={styles.square}
            data-part="square"
            role="group"
            aria-label={`Saturation ${Math.round(color.hsv().s * 100)}%, value ${Math.round(color.hsv().v * 100)}%. Arrow keys adjust saturation and value.`}
            style={{
              background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${color.hsv().h} 100% 50%))`
            }}
          >
            <i
              data-part="marker"
              class={styles.marker}
              style={{ left: `${color.hsv().s * 100}%`, top: `${(1 - color.hsv().v) * 100}%` }}
            />
          </div>
          <div
            {...hueTrack}
            class={styles.track}
            data-part="hue"
            role="slider"
            aria-label="Hue"
            aria-valuemin={0}
            aria-valuemax={360}
            aria-valuenow={Math.round(color.hsv().h)}
            style={{ background: hueGradient }}
          >
            <i style={{ left: `${color.hsv().h / 3.6}%` }} />
          </div>
          <select
            data-hint
            data-part="models"
            aria-label="Colour model"
            value={space()}
            onChange={(event) => setSpace(event.currentTarget.value as ReturnType<typeof space>)}
          >
            <option value="rgb">RGB</option>
            <option value="hsv">HSV</option>
            <option value="hsl">HSL</option>
          </select>
          <div class={styles.channels} data-part="channels">
            <For each={[0, 1, 2]}>
              {(index) => {
                const track = createTrack({
                  value: () => ({ x: channel(index).current / channel(index).max }),
                  onInput: ({ x }) => channel(index).apply(x * channel(index).max)
                });
                return (
                  <label>
                    <WireLabel width="0.75em" />
                    <div
                      {...track}
                      class={styles.track}
                      role="slider"
                      aria-label={`${space()} ${channel(index).key}`}
                      aria-valuemin={0}
                      aria-valuemax={channel(index).max}
                      aria-valuenow={Math.round(channel(index).current)}
                      style={{ background: channel(index).background }}
                    >
                      <i style={{ left: `${(channel(index).current / channel(index).max) * 100}%` }} />
                    </div>
                    <input
                      type="number"
                      aria-label={`${space()} ${channel(index).key} value`}
                      min={0}
                      max={channel(index).max}
                      value={Math.round(channel(index).current)}
                      onChange={(event) => {
                        const text = event.currentTarget.value;
                        const value = Number(text);

                        if (text.trim() && Number.isFinite(value)) {
                          channel(index).apply(Math.max(0, Math.min(channel(index).max, value)));
                        }

                        event.currentTarget.value = String(Math.round(channel(index).current));
                      }}
                    />
                  </label>
                );
              }}
            </For>
          </div>
          <div class={styles.exact}>
            <button
              data-hint
              data-part="original"
              aria-label="Restore opening colour"
              style={{ background: saved() }}
              onClick={() => color.setHex(saved())}
            />
            <input
              data-part="hex"
              aria-label="Hex colour"
              value={color.hex()}
              onChange={(event) => {
                if (!color.setHex(event.currentTarget.value)) {
                  event.currentTarget.value = color.hex();
                }
              }}
            />
            <button data-part="apply" aria-label="Apply colour" onClick={() => close()}>
              ✓
            </button>
          </div>
          <small data-hint>Arrows adjust · Shift ×10 · Esc restores</small>
        </section>
      </Show>
    </div>
  );
}

const hueGradient = 'linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)';

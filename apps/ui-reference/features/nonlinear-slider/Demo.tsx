import { createSignal, onCleanup } from 'solid-js';
import { createPiecewiseScale } from './createPiecewiseScale';
import styles from './Demo.module.css';

/** Compares equal track travel over the same brush-size range. */
export default function Demo() {
  const [linear, setLinear] = createSignal(1);
  const [nonlinear, setNonlinear] = createSignal(1);

  return (
    <div class={styles.window}>
      <div class={styles.demo}>
        <header data-hint>
          <button
            data-part="reset"
            data-hint
            onClick={() => {
              setLinear(1);
              setNonlinear(1);
            }}
          >
            Reset
          </button>
        </header>
        <div class={styles.columns}>
          <SizeControl label="Linear" part="linear" scale={linearScale} value={linear()} onChange={setLinear} />
          <SizeControl
            label="Nonlinear"
            part="nonlinear"
            scale={brushScale}
            value={nonlinear()}
            onChange={setNonlinear}
          />
        </div>
        <p data-part="hint" data-hint>
          Same travel. More room for small sizes on the right.
        </p>
      </div>
    </div>
  );
}

/** Native input handles real input; a capture adapter lets the scripted story drag it too. */
function SizeControl(props: {
  label: string;
  part: 'linear' | 'nonlinear';
  scale: ReturnType<typeof createPiecewiseScale>;
  value: number;
  onChange: (value: number) => void;
}) {
  let scripted: { element: HTMLInputElement; id: number } | undefined;
  const updateScripted = (event: PointerEvent & { currentTarget: HTMLInputElement }) => {
    if (event.pointerId !== scripted?.id) {
      return;
    }

    const box = event.currentTarget.getBoundingClientRect();
    props.onChange(props.scale.snapAt((event.clientX - box.left - 7) / (box.width - 14)));
  };
  const release = () => {
    const previous = scripted;
    scripted = undefined;

    if (previous?.element.hasPointerCapture(previous.id)) {
      previous.element.releasePointerCapture(previous.id);
    }
  };
  onCleanup(release);

  return (
    <section class={styles.control}>
      <strong data-hint>{props.label}</strong>
      <div class={styles.preview} data-part="preview" aria-hidden="true">
        <span class={styles.dot} style={{ width: `${Math.max(1, props.value / 50)}px`, 'aspect-ratio': '1' }} />
        <small data-hint>1:50</small>
      </div>
      <label class={styles.number}>
        <input
          data-part={props.part === 'linear' ? 'linear-number' : 'nonlinear-number'}
          aria-label={`${props.label} brush size`}
          type="number"
          min={props.scale.min}
          max={props.scale.max}
          step={props.scale.step}
          value={props.value}
          onChange={(event) => {
            const value = event.currentTarget.valueAsNumber;
            const next = Number.isFinite(value)
              ? Math.max(props.scale.min, Math.min(props.scale.max, value))
              : props.value;
            props.onChange(next);
            event.currentTarget.value = String(next);
          }}
        />
        <span data-hint>px</span>
      </label>
      <input
        class={styles.range}
        data-part={props.part}
        type="range"
        aria-label={`${props.label} brush size slider`}
        aria-valuetext={`${props.value} pixels`}
        min="0"
        max="1000"
        step="1"
        value={props.scale.positionAt(props.value) * 1000}
        onInput={(event) => props.onChange(props.scale.snapAt(event.currentTarget.valueAsNumber / 1000))}
        onPointerDown={(event) => {
          if (event.isTrusted || event.button !== 0 || scripted) {
            return;
          }

          scripted = { element: event.currentTarget, id: event.pointerId };
          event.currentTarget.setPointerCapture(event.pointerId);
          updateScripted(event);
        }}
        onPointerMove={updateScripted}
        onPointerUp={(event) => {
          if (scripted?.id === event.pointerId) {
            release();
          }
        }}
        onPointerCancel={(event) => {
          if (scripted?.id === event.pointerId) {
            release();
          }
        }}
        onLostPointerCapture={() => {
          scripted = undefined;
        }}
      />
      <div class={styles.ends} data-hint>
        <span>1</span>
        <span>5000</span>
      </div>
    </section>
  );
}

const linearScale = createPiecewiseScale({
  breakpoints: [
    [0, 1],
    [1, 5000]
  ],
  step: 0.1
});
const brushScale = createPiecewiseScale({
  breakpoints: [
    [0, 1],
    [0.505, 102],
    [0.75, 200],
    [0.9, 500],
    [1, 5000]
  ],
  step: 0.1
});

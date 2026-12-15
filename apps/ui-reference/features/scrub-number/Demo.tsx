import { createSignal } from 'solid-js';
import { WireLabel } from '../../src/wire/Wire';
import { createScrub, type ScrubOptions } from './createScrub';
import styles from './Demo.module.css';

/** Compact inspector with logarithmic size, bounded opacity and wrapping rotation. */
export default function Demo() {
  return (
    <div class={styles.root} data-part="inspector">
      <section class={styles.panel}>
        <Field name="Size" part="size" initial={32} unit="px" scale="log" min={1} max={512} step={0.1} />
        <Field name="Opacity" part="opacity" initial={65} unit="%" min={0} max={100} />
        <Field name="Angle" part="angle" initial={350} unit="°" min={0} max={360} wrap />
        <p data-hint data-part="hint" tabindex={-1} onPointerDown={(event) => event.currentTarget.focus()}>
          Tap to type · Drag ↔<br />
          Move away for fine control
          <br />
          Shift ×10 · Esc cancels
        </p>
      </section>
    </div>
  );
}

/** One labelled input; live draft and last committed value are shown separately. */
function Field(
  props: Omit<ScrubOptions, 'value' | 'onChange'> & { name: string; part: string; initial: number; unit: string }
) {
  const [saved, setSaved] = createSignal(props.initial);
  const { input, fill, scrubbing, editing } = createScrub({
    ...props,
    value: saved,
    onChange: (value) => {
      setSaved(value);
    }
  });
  return (
    <div class={styles.row}>
      <WireLabel width="3em" />
      <span class={styles.field} data-active={scrubbing() || editing() ? '' : undefined}>
        <i data-part="fill" style={{ width: `${fill() * 100}%` }} />
        <input {...input} aria-label={props.name} data-part={props.part} />
        <span class={styles.unit} data-hint>
          {props.unit}
        </span>
      </span>
      <small data-part="saved" data-hint>
        Saved {saved()}
      </small>
    </div>
  );
}

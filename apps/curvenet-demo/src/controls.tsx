import s from './App.module.css';

/** The two demo models. */
export type Model = 'dragon' | 'limb';

/** Page title with the switch between the dragon and the limb demo. */
export function ModelTabs(props: { model: Model; onModel: (model: Model) => void }) {
  return (
    <header class={s.header}>
      <h1 class={s.title}>Curvenet · Profile Mover</h1>
      <div class={s.segmented} role="radiogroup" aria-label="Модель">
        <button class={s.segment} aria-pressed={props.model === 'dragon' ? 'true' : 'false'} onClick={() => props.onModel('dragon')}>
          Дракон
        </button>
        <button class={s.segment} aria-pressed={props.model === 'limb' ? 'true' : 'false'} onClick={() => props.onModel('limb')}>
          Рука
        </button>
      </div>
    </header>
  );
}

/** A labelled range input that reports whole numbers. */
export function Slider(props: {
  label: string;
  unit: string;
  min: number;
  max: number;
  value: number;
  disabled?: boolean;
  onInput: (value: number) => void;
}) {
  return (
    <label class={s.slider}>
      <span class={s.sliderLabel}>
        {props.label}
        <output>
          {props.value}
          {props.unit}
        </output>
      </span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={1}
        value={props.value}
        disabled={props.disabled}
        onInput={(e) => props.onInput(Number(e.currentTarget.value))}
      />
    </label>
  );
}

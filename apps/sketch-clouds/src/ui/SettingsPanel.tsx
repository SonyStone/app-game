import { For } from 'solid-js';
import type { RenderSettings } from '../gpu/renderer';
import type { RenderStats } from '../scene/createCloudStudio';
import styles from './SettingsPanel.module.css';

/** The panel's sliders: setting key, label, range and how to print the value. */
const SLIDERS: {
  key: keyof RenderSettings;
  label: string;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
}[] = [
  { key: 'bounces', label: 'Bounces', min: 1, max: 64, step: 1, format: (value) => String(value) },
  { key: 'density', label: 'Density', min: 0.2, max: 3, step: 0.05, format: (value) => `${value.toFixed(2)}×` },
  { key: 'sunElevation', label: 'Sun height', min: 2, max: 85, step: 1, format: (value) => `${value}°` },
  { key: 'sunAzimuth', label: 'Sun direction', min: 0, max: 360, step: 1, format: (value) => `${value}°` },
  {
    key: 'resolution',
    label: 'Resolution',
    min: 0.25,
    max: 1,
    step: 0.05,
    format: (value) => `${Math.round(value * 100)}%`
  }
];

/** Render settings sliders with the accumulation progress underneath. */
export function SettingsPanel(props: {
  settings: RenderSettings;
  stats: RenderStats;
  onChange: (key: keyof RenderSettings, value: number) => void;
}) {
  return (
    <section class={styles.panel} aria-label="Render settings">
      <For each={SLIDERS}>
        {(slider) => (
          <label class={styles.slider}>
            <span>{slider.label}</span>
            <output>{slider.format(props.settings[slider.key])}</output>
            <input
              type="range"
              min={slider.min}
              max={slider.max}
              step={slider.step}
              value={props.settings[slider.key]}
              onInput={(event) => props.onChange(slider.key, Number(event.currentTarget.value))}
            />
          </label>
        )}
      </For>
      <p class={styles.stats}>
        light {Math.floor(props.stats.lightSamples)} paths/voxel · {props.stats.width}×{props.stats.height}
        <br />
        GPU ms: light {props.stats.lightMs.toFixed(1)} · view {props.stats.viewMs.toFixed(1)}
        {props.stats.bakeMs === undefined ? '' : ` · bake ${props.stats.bakeMs.toFixed(1)}`}
      </p>
    </section>
  );
}

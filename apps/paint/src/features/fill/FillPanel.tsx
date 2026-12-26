import { Show } from 'solid-js';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import panelStyles from '../../shared/ui/ToolPanel.module.css';
import type { FillSettings } from './createFill';

/** Settings of the bucket fill. It fills with the current color, into the active layer. */
export function FillPanel(props: {
  settings: FillSettings;
  /** Omits the bottom explanatory paragraph in compact popovers. */
  compact?: boolean;
  onChange: (patch: Partial<FillSettings>) => void;
}) {
  return (
    <section>
      <label class={panelStyles.number}>
        Tolerance
        <ScrubNumber
          label="Fill tolerance"
          min={0}
          max={255}
          value={props.settings.tolerance}
          onInput={(tolerance) => props.onChange({ tolerance })}
          onChange={(tolerance) => props.onChange({ tolerance })}
        />
      </label>
      <label class={panelStyles.number}>
        Expand
        <ScrubNumber
          label="Fill expand"
          min={0}
          max={32}
          unit="px"
          value={props.settings.expand}
          onInput={(expand) => props.onChange({ expand })}
          onChange={(expand) => props.onChange({ expand })}
        />
      </label>
      <label class={panelStyles.number}>
        Close gaps
        <ScrubNumber
          label="Fill close gaps"
          min={0}
          max={32}
          step={2}
          unit="px"
          value={props.settings.gap * 2}
          onInput={(width) => props.onChange({ gap: width / 2 })}
          onChange={(width) => props.onChange({ gap: width / 2 })}
        />
      </label>
      <label class={panelStyles.number}>
        Opacity
        <ScrubNumber
          label="Fill opacity"
          min={1}
          max={100}
          unit="%"
          value={Math.round(props.settings.opacity * 100)}
          onInput={(percent) => props.onChange({ opacity: percent / 100 })}
          onChange={(percent) => props.onChange({ opacity: percent / 100 })}
        />
      </label>
      <label class={panelStyles.check}>
        <input
          type="checkbox"
          checked={props.settings.antialias}
          onChange={(event) => props.onChange({ antialias: event.currentTarget.checked })}
        />
        Smooth edges
      </label>
      <label class={panelStyles.mixing}>
        Sample
        <select
          aria-label="Fill sample"
          value={props.settings.source}
          onChange={(event) => props.onChange({ source: event.currentTarget.value === 'layer' ? 'layer' : 'all' })}
        >
          <option value="all">All layers</option>
          <option value="layer">Active layer</option>
        </select>
      </label>
      <Show when={!props.compact}>
        <p class={panelStyles.panelNote}>
          Fills the area of similar color around the click with the current color, into the active layer. Tolerance
          decides how different a color may be; Expand grows the fill under line edges; Close gaps keeps it from leaking
          through openings in the line art up to that wide. The fill stays inside the view.
        </p>
      </Show>
    </section>
  );
}

import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import { PanelHeader } from '../../shared/ui/PanelHeader';
import { PickerScale } from '../../shared/ui/createPickerPixels';
import { partData, type Part, type Span } from './board';
import { useGrid } from './grid';
import styles from './LegoStudio.module.css';
import { lookFits, resolveLook } from './looks';
import { PartFrame } from './PartFrame';
import { partLooks } from './parts';

/**
 * Chooses how `part` looks at its current size, showing every choice live and in miniature, like Android's widget
 * picker; the look it shows is marked. Looks that do not fit it show the size they need and stay disabled until the
 * part grows. Choices apply at once, so the part behind shows them too.
 */
export function LookChooser(props: {
  part: Part;
  /** Shows `look` at the part's size. */
  onLook: (look: string) => void;
  onDone: () => void;
}) {
  const grid = useGrid();
  const options = () => (props.part[partData]?.invalid ? undefined : partLooks(props.part.kind));
  const span = () => props.part.span;
  /** What the part shows at this size, chosen here, at a smaller size or automatically. */
  const shown = () => {
    const found = options();
    return found
      ? resolveLook(props.part.looks, span(), found.looks, found.auto(grid.room(span())), grid.room(span()))
      : '';
  };

  return (
    <Show when={options()}>
      {(found) => (
        <div class={styles.chooser}>
          <PanelHeader title={`Look at ${span().columns}×${span().rows}`} onClose={props.onDone} />
          <div class={styles.choices}>
            <For each={found().looks} keyed={(look) => look.id}>
              {(look) => {
                const minimum = () => grid.minimumSpan(look().min);
                const fitting = () => lookFits(look(), grid.room(span()));
                return (
                  <Choice
                    label={look().label}
                    note={fitting() ? undefined : `from ${minimum().columns}×${minimum().rows}`}
                    selected={shown() === look().id}
                    disabled={!fitting()}
                    onChoose={() => props.onLook(look().id)}
                  >
                    <PartPreview kind={props.part.kind} span={fitting() ? span() : minimum()} look={look().id} />
                  </Choice>
                );
              }}
            </For>
          </div>
        </div>
      )}
    </Show>
  );
}

/** Side of a choice's preview in CSS pixels. */
const previewSize = 96;

function Choice(props: {
  label: string;
  note?: string;
  selected: boolean;
  disabled?: boolean;
  onChoose: () => void;
  children: JSX.Element;
}) {
  return (
    <button
      type="button"
      class={styles.choice}
      data-selected={props.selected ? '' : undefined}
      disabled={props.disabled}
      aria-pressed={props.selected ? 'true' : 'false'}
      onClick={() => props.onChoose()}
    >
      {props.children}
      <span class={styles.choiceLabel}>{props.label}</span>
      <Show when={props.note}>
        <span class={styles.choiceNote}>{props.note}</span>
      </Show>
    </button>
  );
}

/** The part as it would show `look` at `span`, scaled down into a preview and not pressable. */
function PartPreview(props: { kind: string; span: Span; look: string }) {
  const grid = useGrid();
  const width = () => grid.length(props.span.columns);
  const height = () => grid.length(props.span.rows);
  const scale = () => Math.min(1, previewSize / width(), previewSize / height());

  return (
    <div class={styles.preview} inert>
      <div class={styles.previewTile} style={{ width: `${width()}px`, height: `${height()}px`, scale: `${scale()}` }}>
        <PickerScale value={scale}>
          <PartFrame
            class={styles.content}
            mode="preview"
            kind={props.kind}
            span={props.span}
            look={props.look}
            onPopup={() => {}}
          />
        </PickerScale>
      </div>
    </div>
  );
}

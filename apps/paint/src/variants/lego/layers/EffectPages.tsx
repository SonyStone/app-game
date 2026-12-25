import {
  effectNames,
  newEffect,
  newEffectKinds,
  orderEffects,
  placeStroke,
  type LayerEffect
} from '@app-game/paint-core/layerEffects';
import { createEffect, createSignal, For, Show, untrack } from 'solid-js';
import { SketchIcon } from '../../../shared/ui/SketchIcon';
import styles from './LayersStrip.module.css';
import { LegoSlider } from './LegoSlider';

/**
 * The effects of one layer, each with a switch and a way to its settings, over the tiles that add those it has not. `onChange`
 * gets the whole list, in the order it paints, once per change; `onOpen` the place of an effect in it, also of one just
 * added. New effects are made for what `color`, the brush's, painted.
 */
export function EffectList(props: {
  effects: readonly LayerEffect[];
  color: LayerEffect['color'];
  disabled: boolean;
  onChange: (effects: LayerEffect[]) => void;
  onOpen: (index: number) => void;
}) {
  const add = (kind: (typeof newEffectKinds)[number]) => {
    const effect = newEffect(kind, props.color);
    const effects = orderEffects([...props.effects, effect]);
    props.onChange(effects);
    props.onOpen(effects.indexOf(effect));
  };
  const toggle = (index: number) =>
    props.onChange(
      props.effects.map((effect, at) => {
        const { hidden, ...shown } = effect;
        return at !== index ? effect : hidden ? (shown as LayerEffect) : { ...effect, hidden: true };
      })
    );

  return (
    <>
      <Show when={props.effects.length > 0}>
        <div class={styles.effectList} role="group" aria-label="Effects of the layer">
          <For each={props.effects} keyed={false}>
            {(effect, index) => (
              <div class={styles.effectRow} data-off={effect().hidden ? '' : undefined}>
                <button
                  type="button"
                  class={styles.fusedBtn}
                  aria-label={`${effect().hidden ? 'Show' : 'Hide'} ${effectNames[effect().kind]}`}
                  aria-pressed={effect().hidden ? 'false' : 'true'}
                  onClick={() => toggle(index)}
                >
                  <SketchIcon name={effect().hidden ? 'hidden' : 'eye'} size={14} />
                </button>
                <button
                  type="button"
                  class={styles.effectName}
                  aria-label={`Open ${effectNames[effect().kind]}`}
                  onClick={() => props.onOpen(index)}
                >
                  <span class={styles.effectSwatch} style={{ background: css(effect().color) }} />
                  <span>{effectNames[effect().kind]}</span>
                  <span class={styles.navChevron} aria-hidden="true">
                    ›
                  </span>
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>
      <div class={styles.lightToggleGrid} role="group" aria-label="Add effect">
        <For each={newEffectKinds.filter((kind) => !props.effects.some((effect) => effect.kind === kind))}>
          {(kind) => (
            <button type="button" class={styles.lightToggleTile} disabled={props.disabled} onClick={() => add(kind)}>
              + {effectNames[kind]}
            </button>
          )}
        </For>
      </div>
    </>
  );
}

/**
 * The settings of the effect at `index` of `effects`. A drag previews the whole list with `onPreview` and commits it
 * once, on release, with `onChange`; one that is cancelled takes the preview back with `onPreview(undefined)`. A change
 * that moves the effect to another place in the painting order, as another stroke position does, tells `onMove`.
 */
export function EffectSettings(props: {
  effects: readonly LayerEffect[];
  index: number;
  /** The brush's color, which a tap gives the effect. */
  color: LayerEffect['color'];
  onPreview: (effects: LayerEffect[] | undefined) => void;
  onChange: (effects: LayerEffect[]) => void;
  onMove: (index: number) => void;
}) {
  /** Settings being dragged, or committed and not yet in the drawing's state. */
  const [draft, setDraft] = createSignal<LayerEffect>();
  const shown = () => draft() ?? props.effects[props.index];
  // The state caught up with the last commit, or an undo replaced it.
  createEffect(
    () => props.effects,
    () => {
      setDraft(undefined);
    }
  );

  const withEffect = (effect: LayerEffect) => props.effects.map((other, at) => (at === props.index ? effect : other));
  const input = (effect: LayerEffect) => {
    setDraft(effect);
    props.onPreview(withEffect(effect));
  };
  const cancel = () => {
    setDraft(undefined);
    props.onPreview(undefined);
  };
  const commit = (effect: LayerEffect) => {
    if (JSON.stringify(effect) === JSON.stringify(untrack(() => props.effects[props.index]))) {
      cancel();
      return;
    }

    setDraft(effect);
    const effects = orderEffects(withEffect(effect));
    const moved = effects.indexOf(effect);
    if (moved !== props.index) {
      props.onMove(moved);
    }

    props.onChange(effects);
  };

  return (
    <Show when={shown()}>
      {(effect) => (
        <>
          <button
            type="button"
            class={styles.tileRowBtn}
            aria-label="Use the brush color"
            onClick={() => commit({ ...effect(), color: props.color })}
          >
            <span class={styles.tileRowLead}>
              <span class={styles.effectSwatch} style={{ background: css(effect().color) }} />
              <span>Color</span>
            </span>
            <span class={styles.tileRowValue}>
              Use brush <span class={styles.effectSwatch} style={{ background: css(props.color) }} />
            </span>
          </button>
          <Show when={asStroke(effect())}>
            {(stroke) => (
              <div class={styles.fusedRow} role="group" aria-label="Stroke position">
                <For each={positions}>
                  {([position, label]) => (
                    <button
                      type="button"
                      class={styles.fusedBtn}
                      aria-pressed={stroke().position === position ? 'true' : 'false'}
                      onClick={() => commit(placeStroke(stroke(), position))}
                    >
                      {label}
                    </button>
                  )}
                </For>
              </div>
            )}
          </Show>
          <LegoSlider
            label="Opacity"
            value={Math.round(effect().opacity * 100)}
            onInput={(value) => input({ ...effect(), opacity: value / 100 })}
            onCancel={cancel}
            onChange={(value) => commit({ ...effect(), opacity: value / 100 })}
          />
          <For each={sliders.filter(({ field }) => field in effect())}>
            {({ field, label, min, max, unit }) => {
              const value = () => numberOf(effect(), field);
              // An angle set here is the effect's own, no longer the document's global light.
              const changed = (next: number) =>
                ({
                  ...effect(),
                  [field]: next,
                  ...(field === 'angle' && 'globalLight' in effect() ? { globalLight: false } : {})
                }) as LayerEffect;
              return (
                <LegoSlider
                  label={label}
                  min={field === 'size' && effect().kind === 'stroke' ? 1 : min}
                  max={Math.max(field === 'size' && effect().kind === 'stroke' ? 50 : max, Math.ceil(value()))}
                  unit={unit}
                  value={field === 'angle' ? wrapped(value()) : Math.round(value())}
                  onInput={(next) => input(changed(next))}
                  onCancel={cancel}
                  onChange={(next) => commit(changed(next))}
                />
              );
            }}
          </For>
        </>
      )}
    </Show>
  );
}

const positions = [
  ['outside', 'Outside'],
  ['center', 'Center'],
  ['inside', 'Inside']
] as const;

/** The settings of effects that are numbers, for those effects that have them. */
const sliders = [
  { field: 'size', label: 'Size', min: 0, max: 100, unit: 'px' },
  { field: 'distance', label: 'Distance', min: 0, max: 100, unit: 'px' },
  { field: 'angle', label: 'Light angle', min: -180, max: 180, unit: '°' }
] as const;

function numberOf(effect: LayerEffect, field: (typeof sliders)[number]['field']): number {
  return (effect as Partial<Record<typeof field, number>>)[field] ?? 0;
}

/** `angle` in whole degrees from −180 to 180. */
function wrapped(angle: number) {
  const degrees = Math.round(angle) % 360;
  return degrees > 180 ? degrees - 360 : degrees < -180 ? degrees + 360 : degrees;
}

function asStroke(effect: LayerEffect) {
  return effect.kind === 'stroke' ? effect : undefined;
}

function css([red, green, blue]: LayerEffect['color']) {
  return `rgb(${red} ${green} ${blue})`;
}

import type { Point } from '@app-game/paint-core/camera';
import { createEffect, createSignal, Show } from 'solid-js';
import { path } from '../../../features/properties';
import { SketchIcon } from '../../../shared/ui/SketchIcon';
import styles from '../LayerParts.module.css';
import { definePart } from './definition';

/**
 * Takes a color off the drawing. In the pen menu, which was called over a place of the drawing, it shows the color seen
 * there and a press paints with it. On the board, with no such place, a press arms the canvas: the next touch picks,
 * with the magnifier under it.
 */
export const colorHerePart = definePart({
  kind: 'color:here',
  family: 'color',
  group: 'colors',
  section: 'Color',
  label: 'Color here',
  icon: 'picker',
  endsMenu: true,
  needs: (s, f) => {
    /** The last sample and where it was taken; another call of the menu makes it stale at once. */
    const [sample, setSample] = createSignal<{ point: Point; color: string | null }>();
    const seen = () => (sample()?.point === s.workspace.penPoint() ? sample()?.color : undefined);
    let latest = 0;

    createEffect(
      () => (f.mode === 'live' && s.document.ready() ? s.workspace.penPoint() : undefined),
      (point) => {
        const request = ++latest;
        if (point) {
          void s.color.at(point).then((picked) => {
            if (request === latest && picked.isOk()) {
              setSample({ point, color: picked.value.color });
            }
          });
        }
      }
    );

    return {
      /** The menu was called over a place of the drawing, whether its color is known yet or not. */
      get place() {
        return f.mode === 'live' && s.workspace.penPoint() !== undefined;
      },
      /** The color under the called menu; null where nothing shows, undefined until it is known. */
      get color() {
        return seen();
      },
      get chosen() {
        return seen() === s.properties.bind(path.color.value).read();
      },
      get armed() {
        return s.color.picking();
      },
      onPress: f.command((color: string | null | undefined) =>
        color
          ? s.operators.dispatch('color.set', { color }, { source: 'part' })
          : s.operators.dispatch(s.color.picking() ? 'color.cancelPicker' : 'color.armPicker', undefined, { source: 'part' })
      )
    };
  },
  View: (props) => (
    <button
      type="button"
      class={styles.colorHere}
      style={{ background: props.color ?? undefined }}
      data-seen={props.color ? '' : undefined}
      aria-label={props.color ? `Color here: ${props.color}` : props.place ? 'Color here' : 'Pick a color from the drawing'}
      aria-pressed={(props.color ? props.chosen : props.armed) ? 'true' : 'false'}
      disabled={props.place && !props.color}
      onClick={() => props.onPress(props.color)}
    >
      <Show when={props.color} fallback={<SketchIcon name="picker" size={20} />}>
        <span class={styles.layerHereMark}>
          <SketchIcon name="picker" size={12} />
        </span>
      </Show>
    </button>
  )
});

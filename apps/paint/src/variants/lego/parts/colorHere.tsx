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
    const [seen, setSeen] = createSignal<string | null>();
    let latest = 0;

    createEffect(
      () => (f.mode === 'live' && s.document.ready() ? s.workspace.penPoint() : undefined),
      (point) => {
        const request = ++latest;
        setSeen(undefined);
        if (point) {
          void s.color.at(point).then((picked) => {
            if (request === latest && picked.isOk()) {
              setSeen(picked.value.color);
            }
          });
        }
      }
    );

    return {
      /** The color under the called menu; null where nothing shows, undefined without such a place. */
      get color() {
        return s.workspace.penPoint() && seen();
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
      aria-label={props.color ? `Color here: ${props.color}` : 'Pick a color from the drawing'}
      aria-pressed={props.color ? (props.chosen ? 'true' : 'false') : props.armed ? 'true' : 'false'}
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

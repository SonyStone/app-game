import type { Point } from '@app-game/paint-core/camera';
import { createEffect, createMemo, createSignal, onSettled, Show } from 'solid-js';
import { layerUnder } from '../../../features/layers';
import { SketchIcon } from '../../../shared/ui/SketchIcon';
import styles from '../LayerParts.module.css';
import type { LegoServices } from '../LegoServices';
import { definePart, type PartBinding } from './definition';

/**
 * Picks a layer by its paint on the drawing. In the pen menu, which was called over a place of the drawing, it shows
 * the layer painted there and a press makes it active; the next press goes to the layer under that one. On the board,
 * with no such place, a press arms the canvas: the next touch picks the layer it lands on.
 */
export const layerHerePart = definePart({
  kind: 'layers:here',
  family: 'action',
  group: 'layer-list',
  section: 'Layers',
  label: 'Layer here',
  icon: 'layerPick',
  needs: (s, f) => {
    const found = createLayersUnderPen(s, f);
    const active = createMemo(() => s.document.state().activeId);
    const next = createMemo(() => {
      const id = found() && layerUnder(found()!, active());
      return s.document.state().nodes.find((node) => node.id === id);
    });

    return {
      /** The menu was called over a place of the drawing, whether its layers are known yet or not. */
      get place() {
        return f.mode === 'live' && s.workspace.penPoint() !== undefined;
      },
      get next() {
        return next();
      },
      /** The next layer's place among those painted here, from the top, where there are several. */
      get rank() {
        const ids = found();
        return ids && ids.length > 1 && next() ? `${ids.indexOf(next()!.id) + 1}/${ids.length}` : undefined;
      },
      get chosen() {
        return next() !== undefined && next()!.id === active();
      },
      get thumbnail() {
        return next() && s.document.thumbnail(next()!.id);
      },
      get armed() {
        return s.tools.pickingLayer();
      },
      want: s.document.wantThumbnails,
      onArm: f.command(() => s.operators.dispatch('layer.pick', undefined, { source: 'part' })),
      onSelect: f.command((id: string) => s.operators.dispatch('layer.select', { id }, { source: 'part' }))
    };
  },
  View: (props) => (
    <Show
      when={props.place}
      fallback={
        <button
          type="button"
          class={styles.action}
          aria-label="Pick a layer from the drawing"
          aria-pressed={props.armed ? 'true' : 'false'}
          onClick={props.onArm}
        >
          <SketchIcon name="layerPick" size={20} />
        </button>
      }
    >
      <WantThumbnails want={props.want} />
      <button
        type="button"
        class={styles.layerHere}
        aria-label={props.next ? `Layer here: ${props.next.name}` : 'No layer here'}
        aria-pressed={props.chosen ? 'true' : 'false'}
        title={props.next?.name}
        disabled={!props.next}
        onClick={() => props.next && props.onSelect(props.next.id)}
      >
        <Show when={props.next} fallback={<SketchIcon name="layerPick" size={20} />}>
          <Show when={props.thumbnail}>{(src) => <img src={src()} alt="" />}</Show>
          <span class={styles.layerHereMark}>
            <Show when={props.rank} fallback={<SketchIcon name="layerPick" size={12} />}>
              {(rank) => <>{rank()}</>}
            </Show>
          </span>
        </Show>
      </button>
    </Show>
  )
});

/**
 * The layers painted where the pen menu was called, topmost first; undefined without a called menu, until they are
 * known and in previews. Follows the drawing while the menu stays open.
 */
function createLayersUnderPen(services: LegoServices, frame: PartBinding) {
  /** The last answer and the place it is of; another call of the menu makes it stale at once. */
  const [answer, setAnswer] = createSignal<{ point: Point; layers: readonly string[] }>();
  let latest = 0;

  createEffect(
    () => {
      const point = frame.mode === 'live' && services.document.ready() ? services.workspace.penPoint() : undefined;
      return { point, nodes: point && services.document.state().nodes };
    },
    ({ point }) => {
      const request = ++latest;
      if (point) {
        void services.document.layersAt(point).then((result) => {
          if (request === latest) {
            setAnswer({ point, layers: result.unwrapOr([]) });
          }
        });
      }
    }
  );

  return () => (answer()?.point === services.workspace.penPoint() ? answer()?.layers : undefined);
}

/** Asks for layer thumbnails while mounted. */
function WantThumbnails(props: { want: LegoServices['document']['wantThumbnails'] }) {
  onSettled(() => props.want(40));
  return undefined;
}

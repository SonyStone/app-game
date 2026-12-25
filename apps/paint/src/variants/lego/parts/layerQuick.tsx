import type { JSX } from '@solidjs/web';
import { SketchIcon, type SketchIconName } from '../../../shared/ui/SketchIcon';
import type { LayersModel } from '../layers/layersModel';
import styles from '../LayerParts.module.css';
import { definePart } from './definition';
import { documentLayersModel } from './layers';

/** One-press layer commands that the layers strip keeps in its header and properties; each ends the pen menu. */
export const layerQuickParts = [
  // Adds a mask to the active layer and paints on it; with a mask, goes between it and the pixels.
  quickPart('layers:mask', 'Layer mask', 'mask', (model) => {
    const masks = model.masks!;
    const layer = model.activeLayer();
    const painting = masks.target() === 'mask';

    return {
      label: !layer?.mask ? 'Add mask' : painting ? 'Back to the layer' : 'Paint on the mask',
      pressed: painting,
      press: () => (layer?.mask ? masks.setTarget(layer.id, painting ? 'layer' : 'mask') : layer && masks.add(layer.id))
    };
  }),
  // A Multiply layer clipped to the active one, to shade inside its shape.
  quickPart('layers:shade', 'New shade layer', 'shade', (model) => ({
    label: 'New shade layer',
    press: () => model.addShade?.()
  }))
];

function quickPart(
  kind: string,
  label: string,
  icon: SketchIconName,
  /** What the button says, whether it is on, and what a press does, as `model` is now. */
  state: (model: LayersModel) => { label: string; pressed?: boolean; press: () => void }
) {
  return definePart({
    kind,
    family: 'action',
    group: 'layer-manage',
    section: 'Layers',
    label,
    icon,
    endsMenu: true,
    needs: (s, f) => {
      const model = documentLayersModel(s, f);
      return {
        get state() {
          return state(model);
        },
        get disabled() {
          return !model.ready();
        }
      };
    },
    View: (props): JSX.Element => (
      <button
        type="button"
        class={styles.action}
        disabled={props.disabled}
        aria-label={props.state.label}
        aria-pressed={props.state.pressed === undefined ? undefined : props.state.pressed ? 'true' : 'false'}
        onClick={() => props.state.press()}
      >
        <SketchIcon name={icon} size={20} />
      </button>
    )
  });
}

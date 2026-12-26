import { SketchIcon } from '../../../shared/ui/SketchIcon';
import { AdjustPopup } from '../layers/AdjustPopup';
import styles from '../LayerParts.module.css';
import { definePart } from './definition';
import { documentLayersModel } from './layers';

/** Recolors the active layer: opens the adjustments, or the settings of an active one; see {@link AdjustPopup}. */
export const adjustPart = definePart({
  kind: 'layers:adjust',
  family: 'action',
  group: 'layer-props',
  section: 'Layers',
  label: 'Adjust layer',
  icon: 'adjust',
  // The menu would cover what is being recolored.
  endsMenu: true,
  needs: (s, f) => ({
    get active() {
      const { nodes, activeId } = s.document.state();
      return nodes.some((node) => node.id === activeId && node.kind !== 'group' && node.isAdjustment);
    },
    get disabled() {
      return !s.document.ready();
    },
    onOpen: (anchor: Element) => f.onPopup(anchor, { kind: 'part', partKind: f.kind })
  }),
  View: (props) => (
    <button
      type="button"
      class={styles.action}
      aria-label="Adjust layer"
      aria-pressed={props.active ? 'true' : 'false'}
      disabled={props.disabled}
      onClick={(event) => props.onOpen(event.currentTarget)}
    >
      <SketchIcon name="adjust" size={20} />
    </button>
  ),
  popup: {
    aside: true,
    needs: (s, f) => ({ model: documentLayersModel(s, f), onDone: f.onDone }),
    View: AdjustPopup
  }
});

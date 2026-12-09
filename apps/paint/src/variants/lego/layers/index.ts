import styles from '../LegoStudio.module.css';

export { createPressFollower } from './createPressFollower';
export { LegoSlider } from './LayerPropertiesPopover';
export type { LayerPropertiesPage, LayersStripExtension } from './layersExtension';
export {
  findNode,
  psdBlendModes,
  type BlendIfRange,
  type LayerColorTag,
  type LayerField,
  type LayerLockKind,
  type LayerNode,
  type LayerProperties,
  type LayersModel,
  type PaperState,
  type PsdBlendMode,
  type ReorderZone
} from './layersModel';
export { LayersStripPart } from './LayersStripPart';

/** Supplies LEGO colors, type and corner radii to a strip hosted outside the editor. */
export const layersStripTheme = styles.editor;

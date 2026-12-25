import styles from '../LegoStudio.module.css';

export { createPressFollower } from './createPressFollower';
export { LayerActionTile, LayerBlendRow } from './LayerPropertiesPopover';
export type { LayerEyeHooks, LayerPropertiesPage, LayersStripExtension } from './layersExtension';
export {
  findNode,
  type BlendModeInfo,
  type LayerField,
  type LayerNode,
  type LayerProperties,
  type LayersModel,
  type ReorderZone
} from './layersModel';
export { LayersStripPart } from './LayersStripPart';
export { LegoSlider } from './LegoSlider';

/** Supplies LEGO colors, type and corner radii to a strip hosted outside the editor. */
export const layersStripTheme = styles.editor;

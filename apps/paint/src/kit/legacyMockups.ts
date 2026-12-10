/**
 * Parts that only Paint Lab's legacy mockups (`apps/paint-lab/legacy`) use: the LEGO layers strip that the layers
 * prototype extends, and the brush adjust HUD. The boundary test keeps this module to exactly those names, so
 * retiring a legacy mockup shows which kit names it alone held.
 */
export { BrushAdjustHud } from '../features/brush';
export {
  LayerActionTile,
  LayerBlendRow,
  LayersStripPart,
  LegoSlider,
  createPressFollower,
  findNode,
  layersStripTheme,
  type BlendModeInfo,
  type LayerNode,
  type LayerProperties,
  type LayersModel,
  type LayersStripExtension,
  type ReorderZone
} from '../variants/lego/layers';

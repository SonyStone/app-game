/**
 * Session host capabilities for Paint Lab: the assembled editor session, its stage and window chrome, the LEGO layers
 * strip that Lab mockups extend, and a lazy loader for the whole LEGO studio.
 */
export {
  PaintEditor,
  PaintStage,
  SessionNotices,
  SessionWindows,
  StageDiagnostics,
  StageGuides,
  StageHint,
  StageOverlays,
  createFullscreenToggle,
  createPaintSession,
  type PaintSession
} from '../features/session';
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
export { loadLegoStudio } from './loadLegoStudio';

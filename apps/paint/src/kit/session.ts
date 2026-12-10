/**
 * Session host capabilities for Paint Lab: the assembled editor session, its stage and window chrome, and a lazy
 * loader for the whole LEGO studio.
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
export { loadLegoStudio } from './loadLegoStudio';

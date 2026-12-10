import type { PreviewModal } from '../operations/modalPolicy';

/** Overrides the defaults for a validated raw document mutation. */
export type MutationPolicy = {
  /** Uses the original preview rules for module edits. */
  editModal?: PreviewModal | 'editPreview';
  /** Applies history directly without the operation's modal preflight. */
  directHistory?: true;
  /** Allows the layer mutation to decide whether it changed anything. */
  checkLayerAction?: false;
  /** Surfaces an import error to the dispatch caller even when it was sent back as an RPC reply. */
  throwImportFailure?: true;
  /** Replays the feature equality and receipt rules of engine 1 tapes. */
  legacyFeature?: true;
};

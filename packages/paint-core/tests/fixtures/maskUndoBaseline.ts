/**
 * Frozen results of the mask-undo tape. This module stays free of runtime imports so a browser
 * runner can load it without resolving extensionless TypeScript subpaths.
 */
export const maskUndoDocumentHash = '3a4579ede159d261';

/**
 * The same tape replayed in the Paint app. The app also stores the frames feature, so this hash
 * differs from {@link maskUndoDocumentHash}.
 */
export const maskUndoAppDocumentHash = 'bf64c599703033c5';

/** Hash of the red baseline tile, as `layer-tile-hashes` reports it. */
export const maskUndoPixelTileHash = '1ae0842349a42325';

/** Undo stack left by adding a mask, painting it, and undoing only the paint. */
export const maskUndoHistory = {
  canUndo: true,
  canRedo: true,
  undoIds: [1],
  redoIds: [2],
  states: [
    { id: 0, label: 'Opened document' },
    { id: 1, label: 'State 1' },
    { id: 2, label: 'State 2' }
  ]
};

/** Vitest updates the tape's file snapshot. Review changed hashes here after checking both browser modes. */
export const maskUndoRefreeze = 'pnpm --dir packages/paint-core exec vitest run src/intentLog/goldenTape.test.ts -u';

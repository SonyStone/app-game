import type { Part } from './board';

/**
 * The layers behind a button: the active layer's blend mode and opacity over the wide tree, as Photoshop's panel has
 * them, since painting in layers sets these two far more often than anything else a layer has.
 */
export const layersPanelParts: Part[] = [
  { id: 'blend', kind: 'layers:blend', cell: { column: 0, row: 0 }, span: { columns: 3, rows: 1 } },
  { id: 'opacity', kind: 'value:layer-opacity', cell: { column: 3, row: 0 }, span: { columns: 3, rows: 1 } },
  { id: 'strip', kind: 'layers:strip', cell: { column: 0, row: 1 }, span: { columns: 6, rows: 10 } }
];

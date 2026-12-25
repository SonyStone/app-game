import type { Part } from './board';

/**
 * The layers behind a button: the active layer's blend mode, opacity and adjustments over the wide tree, as Photoshop's
 * panels have them, since painting in layers sets these far more often than anything else a layer has.
 */
export const layersPanelParts: Part[] = [
  { id: 'blend', kind: 'layers:blend', cell: { column: 0, row: 0 }, span: { columns: 3, rows: 1 } },
  { id: 'opacity', kind: 'value:layer-opacity', cell: { column: 3, row: 0 }, span: { columns: 2, rows: 1 }, looks: { '2x1': 'number' } },
  { id: 'adjust', kind: 'layers:adjust', cell: { column: 5, row: 0 }, span: { columns: 1, rows: 1 } },
  { id: 'strip', kind: 'layers:strip', cell: { column: 0, row: 1 }, span: { columns: 6, rows: 10 } }
];

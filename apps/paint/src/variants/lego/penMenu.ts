import { partsBounds, type Board, type Panel, type Part, type Point } from './board';
import { layersPanelParts } from './layersPanelParts';
import { swatchPanelParts } from './swatchPanelParts';

/**
 * The pen menu: the panel of a board that comes to the pen instead of lying on the drawing. It is a panel like any
 * other, built from parts and edited in Edit layout, where the Edit bar brings it out as a floating plate; in use it is hidden until
 * the pen's side button, the right mouse button or a key calls it to where the pen is. Every workspace has the same
 * one, kept apart from their boards: the hand learns one menu.
 *
 * As made here it holds what a drawing with nothing else on the screen needs: how the active layer blends, a row of
 * commands given now and then, a row nearer the pen of those given all the time, among them the layer and the color
 * under it, eight tiles around a gap where the pen stands, with the brushes and the colors used last, and the brush's sliders.
 */
export const penMenuPanels: readonly Panel[] = [
  {
    id: 'pen-menu',
    at: { x: 0.5, y: 0.3 },
    floating: true,
    pen: true,
    parts: [
      part('blend', 'layers:blend', 0, 0, 3),
      { ...part('layer-opacity', 'value:layer-opacity', 3, 0, 2), looks: { '2x1': 'number' } },
      part('adjust', 'layers:adjust', 5, 0),
      part('shade', 'layers:shade', 0, 1),
      part('lock', 'layer:lock', 1, 1),
      part('fill', 'action:fill', 2, 1),
      part('file', 'action:file', 3, 1),
      part('brush-settings', 'action:brush-editor', 4, 1),
      part('zen', 'action:zen', 5, 1),
      part('layer-here', 'layers:here', 0, 2),
      part('new-layer', 'layer:add', 1, 2),
      part('mask', 'layers:mask', 2, 2),
      part('flip', 'action:flip', 3, 2),
      part('color-here', 'color:here', 4, 2),
      part('clear', 'color:clear', 5, 2),
      part('undo', 'action:undo', 0, 3, 2, 2),
      part('brushes', 'action:brushes', 2, 3, 2),
      part('last-brush', 'brush:recent-1', 2, 4),
      part('brush-before', 'brush:recent-2', 3, 4),
      part('color', 'color:swatch', 4, 3, 2),
      part('last-color', 'color:recent-1', 4, 4),
      part('color-before', 'color:recent-2', 5, 4),
      part('eraser', 'action:eraser', 0, 5, 2, 2),
      part('layers', 'layers:opener', 4, 5, 2, 2),
      part('lasso', 'action:lasso', 0, 7, 2, 2),
      part('transform', 'action:transform', 2, 7, 2, 2),
      part('redo', 'action:redo', 4, 7, 2, 2),
      part('size', 'value:size', 0, 9, 6),
      part('opacity', 'value:opacity', 0, 10, 6),
      part('smoothing', 'value:brush:smoothing', 0, 11, 6)
    ]
  },
  {
    id: 'pen-color-panel',
    at: { x: 0, y: 0 },
    owner: 'pen-color',
    parts: folder('pen-color', swatchPanelParts)
  },
  {
    id: 'pen-layers-panel',
    at: { x: 0, y: 0 },
    owner: 'pen-layers',
    parts: folder('pen-layers', layersPanelParts)
  }
];

/** The default pen menu as a stored board of its own. */
export const penMenuBoard: Board = { panels: [...penMenuPanels] };

/** `board` without its pen menu and the panels its parts open: what lies on the drawing. */
export function withoutPenMenu(board: Board): Board {
  const called = new Set<string>();
  const panels = [...board.panels];

  for (let found = panels.find((panel) => panel.pen); found; ) {
    panels.splice(panels.indexOf(found), 1);
    found.parts.forEach(({ id }) => called.add(id));
    found = panels.find((panel) => panel.owner !== undefined && called.has(panel.owner));
  }

  return panels.length === board.panels.length ? board : { ...board, panels };
}

/**
 * Where the pen stands in a menu of `parts`, in cells from their grid's origin: the middle of the gap nearest the
 * menu's middle, so that every part is a short move away and none lies under the pen; without a gap, the middle.
 */
export function penStand(parts: readonly Part[]): Point {
  const bounds = partsBounds(parts);
  const middle = { x: bounds.column + bounds.columns / 2, y: bounds.row + bounds.rows / 2 };
  const empty = new Map<string, Point>();

  for (let column = bounds.column; column < bounds.column + bounds.columns; column++) {
    for (let row = bounds.row; row < bounds.row + bounds.rows; row++) {
      if (!parts.some((candidate) => covers(candidate, column, row))) {
        empty.set(`${column},${row}`, { x: column + 0.5, y: row + 0.5 });
      }
    }
  }

  const distance = (point: Point) => Math.hypot(point.x - middle.x, point.y - middle.y);
  const nearest = [...empty.values()].reduce<Point | undefined>(
    (best, point) => (best && distance(best) <= distance(point) ? best : point),
    undefined
  );

  if (!nearest) {
    return middle;
  }

  const gap: Point[] = [];
  const queue = [nearest];

  for (let point = queue.shift(); point; point = queue.shift()) {
    const { x, y } = point;

    if (!empty.delete(`${x - 0.5},${y - 0.5}`)) {
      continue;
    }

    gap.push(point);
    queue.push({ x: x + 1, y }, { x: x - 1, y }, { x, y: y + 1 }, { x, y: y - 1 });
  }

  const average = (axis: 'x' | 'y') => gap.reduce((sum, point) => sum + point[axis], 0) / gap.length;
  return { x: average('x'), y: average('y') };
}

function covers({ cell, span }: Part, column: number, row: number) {
  return (
    column >= cell.column && column < cell.column + span.columns && row >= cell.row && row < cell.row + span.rows
  );
}

/** The parts of the folder `owner` opens, their ids prefixed with the owner's to keep them unique. */
function folder(owner: string, parts: readonly Part[]): Part[] {
  return parts.map((child) => ({ ...child, id: `${owner}-${child.id}` }));
}

/** A part of the default menu, one cell unless `columns` and `rows` say more. */
function part(id: string, kind: string, column: number, row: number, columns = 1, rows = 1): Part {
  return { id: `pen-${id}`, kind, cell: { column, row }, span: { columns, rows } };
}

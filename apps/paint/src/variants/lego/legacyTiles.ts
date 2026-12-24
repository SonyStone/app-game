import {
  cellGap,
  clamp,
  cornerAt,
  freePlacement,
  panelFrame,
  panelPadding,
  partsBounds,
  viewFraction,
  type Board,
  type Panel,
  type Rect,
  type StretchResolver,
  type View
} from './board';

/** Decode untouched workspaces and old panel grids without writing storage or binding tiles to one another. */
export function legacyTiles(board: Board, pitch: number, view: View, stretch: StretchResolver) {
  const roots = board.panels.filter((p) => !p.owner && !p.floating && p.parts.length);

  if (roots.every((panel) => panel.parts.every((part) => part.placement))) {
    return roots;
  }

  const frames = new Map(roots.map((p) => [p.id, panelFrame(pitch, p, view)]));
  const placedDocks: { side: 'left' | 'right'; top: number; bottom: number; endColumn: number }[] = [];

  return roots
    .sort((a, b) => Number(!!b.dock) - Number(!!a.dock))
    .map((panel) => {
      if (panel.parts.every((p) => p.placement)) {
        return panel;
      }

      const frame = frames.get(panel.id)!;
      const bounds = partsBounds(panel.parts);
      const r = legacyPosition(panel, frame.rect, frames);
      const right = panel.dock ? panel.dock === 'right' : r.left + r.width >= view.width - 0.01;
      const bottom = (panel.dockY ?? panel.at.y) === 1;
      const edge = !!panel.dock || right || bottom || Math.abs(r.left) < 0.01 || Math.abs(r.top) < 0.01;
      const y = panel.dock ? clamp((panel.dockY ?? 0) * view.height, view.height - r.height) : r.top;
      let insetColumns = 0;

      if (panel.dock) {
        const stretches = panel.parts.some((part) => stretch(part.kind) === 'rows');
        const dockBottom = stretches ? view.height : y + r.height;

        for (const prev of placedDocks) {
          if (prev.side === panel.dock && prev.top < dockBottom - 0.01 && y < prev.bottom - 0.01) {
            insetColumns = Math.max(insetColumns, prev.endColumn);
          }
        }

        placedDocks.push({ side: panel.dock, top: y, bottom: dockBottom, endColumn: insetColumns + bounds.columns });
      }

      const x = panel.dock
        ? right
          ? view.width - r.width - insetColumns * pitch
          : insetColumns * pitch
        : r.left;
      const originAt = viewFraction({ x: x + panelPadding, y: y + panelPadding }, view, panel.at);
      const parts = panel.parts.map((part) => {
        if (part.placement) {
          return part;
        }

        const column = part.cell.column - bounds.column;
        const row = part.cell.row - bounds.row;
        const left = x + panelPadding + column * pitch;
        const top = y + panelPadding + row * pitch;
        const box = { left, top, width: part.span.columns * pitch - cellGap, height: part.span.rows * pitch - cellGap };
        const placement = edge
          ? cornerAt(box, pitch, view, right, bottom && !stretch(part.kind))
          : freePlacement(originAt, column, row);

        return { ...part, placement };
      });

      return { ...panel, parts };
    });
}

/** A missing legacy neighbour falls back to the last saved free position. */
function legacyPosition(panel: Panel, rect: Rect, frames: Map<string, ReturnType<typeof panelFrame>>) {
  const link = panel.attachment;
  const target = link && frames.get(link.target);

  if (!link || !target) {
    return rect;
  }

  const host = (link.targetPart && target.tiles.get(link.targetPart)) || target.rect;
  const source = (link.sourcePart && frames.get(panel.id)?.tiles.get(link.sourcePart)) || rect;
  const { side, along } = link;
  const vertical = side === 'left' || side === 'right';
  const x = vertical ? (side === 'left' ? -source.width : host.width) : along * (host.width - source.width);
  const y = vertical ? along * (host.height - source.height) : side === 'top' ? -source.height : host.height;

  return { ...rect, left: rect.left + host.left + x - source.left, top: rect.top + host.top + y - source.top };
}

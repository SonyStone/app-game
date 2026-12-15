/** Place a measured card using finite CSS pixels in one coordinate system.
 * Prefer `side`, flip to its opposite when it has more room and the preferred side
 * cannot fit, then shift inside `viewport`. Ties keep the preferred side.
 * `gap` includes the arrow's protrusion; `arrow` is its base width, not height.
 * The caller must size/scroll oversized cards: they pin to the viewport origin
 * and overflow its far edge. If neither side fits, shifting may overlap the anchor.
 * `arrowOffset` is the arrow center along the facing edge, from its left/top.
 * An edge shorter than twice (radius + arrow / 2) gets a centered arrow; no
 * corner-safe solution exists there, so the caller should hide or shrink it.
 */
export function placePopover({
  anchor,
  card,
  viewport,
  side = 'bottom',
  gap = 10,
  radius = 12,
  arrow = 16
}: {
  anchor: PopoverRect;
  card: { width: number; height: number };
  viewport: PopoverRect;
  side?: PopoverSide;
  gap?: number;
  radius?: number;
  arrow?: number;
}) {
  const room = {
    top: anchor.y - viewport.y - gap,
    bottom: viewport.y + viewport.height - anchor.y - anchor.height - gap,
    left: anchor.x - viewport.x - gap,
    right: viewport.x + viewport.width - anchor.x - anchor.width - gap
  };
  const opposite = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' } as const;
  const vertical = side === 'top' || side === 'bottom';
  const extent = vertical ? card.height : card.width;
  if (room[side] < extent && room[opposite[side]] > room[side]) {
    side = opposite[side];
  }

  const centerX = anchor.x + anchor.width / 2;
  const centerY = anchor.y + anchor.height / 2;
  const x = clamp(
    side === 'left'
      ? anchor.x - gap - card.width
      : side === 'right'
        ? anchor.x + anchor.width + gap
        : centerX - card.width / 2,
    viewport.x,
    viewport.x + viewport.width - card.width
  );
  const y = clamp(
    side === 'top'
      ? anchor.y - gap - card.height
      : side === 'bottom'
        ? anchor.y + anchor.height + gap
        : centerY - card.height / 2,
    viewport.y,
    viewport.y + viewport.height - card.height
  );
  const edge = vertical ? card.width : card.height;
  const inset = Math.min(edge / 2, Math.max(0, radius) + Math.max(0, arrow) / 2);
  const arrowOffset = clamp(vertical ? centerX - x : centerY - y, inset, edge - inset);
  return { x, y, side, arrowOffset };
}

/** A measured rectangle; all rectangles must share a coordinate origin. Dimensions are nonnegative. */
export type PopoverRect = { x: number; y: number; width: number; height: number };

/** Physical preferred side of the anchor, independent of text direction. */
export type PopoverSide = 'top' | 'bottom' | 'left' | 'right';

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max));
}

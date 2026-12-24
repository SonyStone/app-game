import { cellGap, panelPadding, type Point, type Rect, type Span, type View } from '../board';
import type { VisiblePanelEntry } from '../windows';

/** Keeps the floating Edit bar inside `bounds` (full view or `safeArea`) with a small edge margin. */
export function clampEditBar(
  point: Point,
  bar: { width: number; height: number },
  bounds: { left?: number; top?: number; width: number; height: number }
): Point {
  const margin = 8;
  const minX = (bounds.left ?? 0) + margin;
  const minY = (bounds.top ?? 0) + margin;
  const maxX = Math.max(minX, (bounds.left ?? 0) + bounds.width - bar.width - margin);
  const maxY = Math.max(minY, (bounds.top ?? 0) + bounds.height - bar.height - margin);

  return {
    x: Math.max(minX, Math.min(point.x, maxX)),
    y: Math.max(minY, Math.min(point.y, maxY))
  };
}

/** The area two rectangles share; 0 when they do not meet. */
export function overlap(a: Rect, b: Rect): number {
  const width = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const height = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  return width > 0 && height > 0 ? width * height : 0;
}

/** The rectangle between two corners `a` and `b`. */
export function bandRect(a: Point, b: Point): Rect {
  return {
    left: Math.min(a.x, b.x),
    top: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y)
  };
}

/** `rect` as absolute position styles. */
export function rectStyle(rect: Rect) {
  return { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` };
}

/** How far `point` lies from `rect`, 0 inside it. */
export function distanceTo(point: Point, rect: Rect): number {
  const x = Math.max(rect.left - point.x, 0, point.x - rect.left - rect.width);
  const y = Math.max(rect.top - point.y, 0, point.y - rect.top - rect.height);
  return Math.hypot(x, y);
}

/** Whether `point` lies inside a non-empty `rect`. */
export function insideRect(point: Point, rect: Rect | undefined): boolean {
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    return false;
  }

  return (
    point.x >= rect.left &&
    point.x <= rect.left + rect.width &&
    point.y >= rect.top &&
    point.y <= rect.top + rect.height
  );
}

/**
 * Computes where a lifted part is held from its top-left corner: scaled catalog tiles map proportionally onto the
 * 1:1 ghost, blocks/spawn items hold near the first cell, and board parts keep the exact press offset.
 */
export function computeGrabOffset(
  pressPoint: Point,
  elementRect: Rect,
  span: Span,
  cellSize: number,
  pitch: number,
  useCornerGrab: boolean
): Point {
  const offset = { x: pressPoint.x - elementRect.left, y: pressPoint.y - elementRect.top };

  if (useCornerGrab) {
    return { x: Math.min(offset.x, cellSize / 2), y: Math.min(offset.y, cellSize / 2) };
  }

  const fullWidth = span.columns * pitch - cellGap;
  const fullHeight = span.rows * pitch - cellGap;

  if (elementRect.width > 0 && elementRect.height > 0 && elementRect.width < fullWidth) {
    return {
      x: (offset.x / elementRect.width) * fullWidth,
      y: (offset.y / elementRect.height) * fullHeight
    };
  }

  return {
    x: Math.max(0, Math.min(offset.x, fullWidth)),
    y: Math.max(0, Math.min(offset.y, fullHeight))
  };
}

/** Hit-test in paint order. A transparent corner of a container passes through to the tiles below. */
export function hit(entries: VisiblePanelEntry[], point: Point) {
  for (const entry of entries.toReversed()) {
    const { panel, frame } = entry;

    if (insideRect(point, frame.grip)) {
      return { entry };
    }

    const part = panel.parts.find((part) => insideRect(point, frame.tiles.get(part.id)));

    if (part) {
      return { entry, part };
    }

    if ((panel.owner || panel.floating) && frame.regions.some((r) => insideRect(point, r))) {
      return { entry };
    }
  }
}

/** Ids of every visible tile intersecting the marquee `band`. */
export function bandSelection(entries: VisiblePanelEntry[], band: Rect) {
  return new Set(
    entries.flatMap(({ frame }) => [...frame.tiles].filter(([, rect]) => overlap(rect, band) > 0).map(([id]) => id))
  );
}

/** Resize handle hit rectangle paired with the growth direction signs along each axis (`0` = locked axis). */
export type ResizeHandle = Rect & { dirX: -1 | 0 | 1; dirY: -1 | 0 | 1 };

/** Cursor axis token matching a handle's growth signs (`x`, `y`, `nwse` or `nesw`). */
export type ResizeAxis = 'x' | 'y' | 'nwse' | 'nesw';

/** Maps a resize handle's growth directions to the cursor axis token used by `.corner`. */
export function resizeAxis(handle: Pick<ResizeHandle, 'dirX' | 'dirY'>): ResizeAxis {
  if (handle.dirY === 0) {
    return 'x';
  }

  if (handle.dirX === 0) {
    return 'y';
  }

  return handle.dirX * handle.dirY < 0 ? 'nesw' : 'nwse';
}

/**
 * Full target and painted knob use the same rectangle. Places the knob on the inner edge whenever the default
 * right/bottom side lacks two cells of growth room and the opposite side has more space, keeps the target inside the
 * viewport, and uses a horizontal-only inner-edge handle for side-wall strips whose height stretches automatically.
 */
export function resizeHandle(tile: Rect, pitch: number, view?: View, stretchRows = false): ResizeHandle {
  const size = Math.min(tile.width, tile.height) < pitch ? 24 : 38;
  const growRoom = 2 * pitch;
  const roomRight = view ? view.width - panelPadding - (tile.left + tile.width) : Infinity;
  const roomLeft = view ? tile.left - panelPadding : 0;
  const roomBottom = view ? view.height - panelPadding - (tile.top + tile.height) : Infinity;
  const roomTop = view ? tile.top - panelPadding : 0;
  const flipX = roomRight < growRoom && roomLeft > roomRight;
  const flipY = roomBottom < growRoom && roomTop > roomBottom;
  const dirX: -1 | 1 = flipX ? -1 : 1;
  const x = flipX ? tile.left : tile.left + tile.width;

  if (stretchRows) {
    return clampHandle(
      {
        left: x - size / 2,
        top: tile.top + tile.height / 2 - size / 2,
        width: size,
        height: size,
        dirX,
        dirY: 0
      },
      view
    );
  }

  const dirY: -1 | 1 = flipY ? -1 : 1;
  const y = flipY ? tile.top : tile.top + tile.height;

  return clampHandle({ left: x - size / 2, top: y - size / 2, width: size, height: size, dirX, dirY }, view);
}

function clampHandle(handle: ResizeHandle, view?: View): ResizeHandle {
  if (!view) {
    return handle;
  }

  const maxLeft = Math.max(0, view.width - handle.width);
  const maxTop = Math.max(0, view.height - handle.height);

  return {
    ...handle,
    left: Math.max(0, Math.min(handle.left, maxLeft)),
    top: Math.max(0, Math.min(handle.top, maxTop))
  };
}

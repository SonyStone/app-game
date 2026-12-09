import {
  canDock,
  cellGap,
  floatingGripHeight,
  freeSpot,
  fromOrigin,
  newId,
  panelPadding,
  partsBounds,
  placePart,
  pruneOwned,
  removePart,
  replacePanel,
  safeArea,
  viewFraction,
  type Board,
  type DockSide,
  type Panel,
  type Part,
  type Point,
  type Rect,
  type Span,
  type StretchResolver
} from '../board';
import { kitOf, unpackKit } from '../kits';
import type { visiblePanels } from '../windows';

/** A board viewport's page offset and 1:1 drawing dimensions in CSS pixels. */
export type BoardViewMetrics = {
  left: number;
  top: number;
  width: number;
  height: number;
};

/** One visible panel entry as positioned by `visiblePanels`. */
export type VisiblePanelEntry = ReturnType<typeof visiblePanels>[number];

/** Selected parts collapsed into one normalized cell block with its top-left view origin. */
export type SelectionBlock = {
  parts: Part[];
  origin: Point;
  span: Span;
  ids: string[];
};

/** Converts page coordinates `point` into board-local 1:1 view pixels. */
export function toViewPoint(point: Point, view: Pick<BoardViewMetrics, 'left' | 'top'>): Point {
  return { x: point.x - view.left, y: point.y - view.top };
}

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

/**
 * Computes the Edit bar's initial overlay position: restores a previously stored view fraction clamped to `safeArea`,
 * or falls back to `freeSpot` so the bar covers no existing panel.
 */
export function computeInitialEditBarSpot(
  pitch: number,
  board: Board,
  view: { width: number; height: number },
  bar: { width: number; height: number },
  stored: Point | undefined,
  minimumSpan: (room: { width: number; height: number }) => Span,
  stretch?: StretchResolver
): Point {
  const area = safeArea(pitch, board, view, true, stretch);
  if (stored) {
    return clampEditBar({ x: stored.x * view.width, y: stored.y * view.height }, bar, area);
  }

  const span = minimumSpan(bar);
  const at = freeSpot(pitch, board, view, span, 16, stretch);
  return clampEditBar({ x: at.x * view.width - panelPadding, y: at.y * view.height - panelPadding }, bar, area);
}

/** Converts an overlay-relative Edit bar position into a board-view `Rect` for `SelectionBar` avoidance. */
export function editBarViewRect(
  pos: Point,
  bar: { width: number; height: number },
  overlay: Point,
  view: Pick<BoardViewMetrics, 'left' | 'top'>
): Rect {
  return {
    left: pos.x + overlay.x - view.left,
    top: pos.y + overlay.y - view.top,
    width: bar.width,
    height: bar.height
  };
}

/**
 * Resolves the screen-edge dock preview with hysteresis: docks within `1 * pitch` of the edge (when `allowed`),
 * and stays docked until pulled inward beyond `1.5 * pitch`.
 */
export function resolveDockPreview(
  current: DockSide | undefined,
  panelLeft: number,
  panelRight: number,
  viewWidth: number,
  pitch: number,
  allowed: (side: DockSide) => boolean
): DockSide | undefined {
  if (current === 'left') {
    return panelLeft <= 1.5 * pitch ? 'left' : undefined;
  }

  if (current === 'right') {
    return viewWidth - panelRight <= 1.5 * pitch ? 'right' : undefined;
  }

  if (panelLeft < pitch && allowed('left')) {
    return 'left';
  }

  if (viewWidth - panelRight < pitch && allowed('right')) {
    return 'right';
  }

  return undefined;
}

/**
 * Finds the top-most panel whose box (expanded by `0.5 * pitch`) contains the pointer point itself, rather than
 * testing the entire footprint of a tall lifted part.
 */
export function pointerTarget(entries: readonly VisiblePanelEntry[], pointer: Point, pitch: number) {
  const halo = pitch / 2;
  let found: VisiblePanelEntry | undefined;
  for (const entry of entries) {
    const rect = grow(entry.frame.rect, halo);
    if (
      pointer.x >= rect.left &&
      pointer.x <= rect.left + rect.width &&
      pointer.y >= rect.top &&
      pointer.y <= rect.top + rect.height
    ) {
      found = entry;
    }
  }

  return found;
}

/**
 * Where a copy of a block of `span` whose cell (0, 0) lies at `origin` goes, as a panel's `at` in a view of `view`
 * size: right of it where there is room, else left, below or above it; right of it, shifted into the view, if
 * nowhere.
 */
export function besideBlock(pitch: number, origin: Point, span: Span, view: { width: number; height: number }): Point {
  const width = span.columns * pitch - cellGap;
  const height = span.rows * pitch - cellGap;
  const gap = pitch / 2 + panelPadding * 2;
  const candidates = [
    { x: origin.x + width + gap, y: origin.y },
    { x: origin.x - width - gap, y: origin.y },
    { x: origin.x, y: origin.y + height + gap },
    { x: origin.x, y: origin.y - height - gap }
  ];
  const fits = ({ x, y }: Point) =>
    x - panelPadding >= 0 &&
    x + width + panelPadding <= view.width &&
    y - panelPadding >= 0 &&
    y + height + panelPadding <= view.height;
  const at = candidates.find(fits) ?? candidates[0]!;
  return viewFraction(at, view, { x: 0, y: 0 });
}

/** The area two rectangles share; 0 when they do not meet. */
export function overlap(a: Rect, b: Rect): number {
  const width = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const height = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  return width > 0 && height > 0 ? width * height : 0;
}

/** `rect` with `by` CSS pixels more on every side. */
export function grow(rect: Rect, by: number): Rect {
  return { left: rect.left - by, top: rect.top - by, width: rect.width + by * 2, height: rect.height + by * 2 };
}

/** Where `part` lies on a plate whose cell (0, 0) starts at `origin`. */
export function partRect(pitch: number, part: Part, origin: Point): Rect {
  return {
    left: origin.x + part.cell.column * pitch,
    top: origin.y + part.cell.row * pitch,
    width: part.span.columns * pitch - cellGap,
    height: part.span.rows * pitch - cellGap
  };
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
  fromBox: boolean,
  useCornerGrab: boolean,
  explicitGrab?: Point
): Point {
  if (explicitGrab) {
    return explicitGrab;
  }

  const offset = { x: pressPoint.x - elementRect.left, y: pressPoint.y - elementRect.top };
  if (useCornerGrab) {
    return { x: Math.min(offset.x, cellSize / 2), y: Math.min(offset.y, cellSize / 2) };
  }

  if (!fromBox) {
    return offset;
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

/** Computes the padded selection bounding box around all visible selected parts, or `undefined` when empty. */
export function selectionRect(
  entries: readonly VisiblePanelEntry[],
  selected: ReadonlySet<string>,
  pitch: number
): Rect | undefined {
  const rects = entries.flatMap(({ panel, frame }) =>
    panel.parts.filter((part) => selected.has(part.id)).map((part) => partRect(pitch, part, frame.origin))
  );
  if (rects.length === 0) {
    return undefined;
  }

  const left = Math.min(...rects.map((rect) => rect.left));
  const top = Math.min(...rects.map((rect) => rect.top));
  const right = Math.max(...rects.map((rect) => rect.left + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.top + rect.height));
  return {
    left: left - selectionPadding,
    top: top - selectionPadding,
    width: right - left + selectionPadding * 2,
    height: bottom - top + selectionPadding * 2
  };
}

/**
 * The selected parts on the board as one block, laid out as they lie on screen in whole cells and counted from its
 * top-left at cell (0, 0), with where that cell lies in view pixels; `undefined` while none on the board is selected.
 */
export function selectionBlock(
  entries: readonly VisiblePanelEntry[],
  selected: ReadonlySet<string>,
  pitch: number
): SelectionBlock | undefined {
  const chosen = entries.flatMap(({ panel, frame }) =>
    panel.parts
      .filter((part) => selected.has(part.id))
      .map((part) => ({
        part,
        at: { x: frame.origin.x + part.cell.column * pitch, y: frame.origin.y + part.cell.row * pitch }
      }))
  );
  if (chosen.length === 0) {
    return undefined;
  }

  const left = Math.min(...chosen.map(({ at }) => at.x));
  const top = Math.min(...chosen.map(({ at }) => at.y));
  // Parts of panels out of step with each other may round onto the same cells; placing them in turn pushes apart.
  const laid = chosen.reduce<Part[]>(
    (parts, { part, at }) =>
      placePart(parts, {
        ...part,
        cell: { column: Math.round((at.x - left) / pitch), row: Math.round((at.y - top) / pitch) }
      }),
    []
  );
  const bounds = partsBounds(laid);
  return {
    parts: fromOrigin(laid),
    origin: { x: left + bounds.column * pitch, y: top + bounds.row * pitch },
    span: { columns: bounds.columns, rows: bounds.rows },
    ids: chosen.map(({ part }) => part.id)
  };
}

/** Returns the single non-owned panel whose parts exactly equal `selected`, if any. */
export function selectedWholePanel(board: Board, selected: ReadonlySet<string>): Panel | undefined {
  if (selected.size === 0) {
    return undefined;
  }

  return board.panels.find(
    (panel) =>
      panel.owner === undefined &&
      panel.parts.length === selected.size &&
      panel.parts.every((part) => selected.has(part.id))
  );
}

/** Rendered height of `part` in CSS pixels, stretching bottommost row-stretchable parts inside docked sidebars. */
export function partHeightPx(
  part: Part,
  panel: Panel,
  frameHeight: number,
  panelBounds: ReturnType<typeof partsBounds>,
  pitch: number,
  stretch?: StretchResolver
): number {
  const base = part.span.rows * pitch - cellGap;
  if (!panel.dock || stretch?.(part.kind) !== 'rows') {
    return base;
  }

  const isBottommost = part.cell.row + part.span.rows === panelBounds.row + panelBounds.rows;
  if (!isBottommost) {
    return base;
  }

  const handle = panel.floating ? floatingGripHeight : 0;
  const available = frameHeight - panelPadding * 2 - handle - (part.cell.row - panelBounds.row) * pitch;
  return Math.max(base, available);
}

/** Whether `panel` can be docked or undocked from the SelectionBar, or `undefined` if neither applies. */
export function dockActionForPanel(
  board: Board,
  panel: Panel | undefined,
  view: { width: number; height: number },
  pitch: number,
  stretch?: StretchResolver
): 'dock' | 'undock' | undefined {
  if (!panel) {
    return undefined;
  }

  if (panel.dock) {
    return 'undock';
  }

  const fitsEither =
    canDock(pitch, board, panel.id, 'left', view, stretch) || canDock(pitch, board, panel.id, 'right', view, stretch);
  return fitsEither ? 'dock' : undefined;
}

/** Returns the board with `panel` toggled between docked and undocked, or `undefined` if docking cannot fit. */
export function toggleDockPanelBoard(
  board: Board,
  panel: Panel,
  entries: readonly VisiblePanelEntry[],
  view: { width: number; height: number },
  pitch: number,
  stretch?: StretchResolver
): Board | undefined {
  if (panel.dock) {
    return replacePanel(board, panel.id, { ...panel, dock: undefined });
  }

  const frame = entries.find((entry) => entry.panel.id === panel.id)?.frame;
  const centerX = frame ? frame.rect.left + frame.rect.width / 2 : panel.at.x * view.width;
  const preferred: DockSide = centerX <= view.width / 2 ? 'left' : 'right';
  const fallback: DockSide = preferred === 'left' ? 'right' : 'left';
  const side = canDock(pitch, board, panel.id, preferred, view, stretch)
    ? preferred
    : canDock(pitch, board, panel.id, fallback, view, stretch)
      ? fallback
      : undefined;
  if (!side) {
    return undefined;
  }

  return replacePanel(board, panel.id, { ...panel, dock: side });
}

/** Removes all parts in `selected` and prunes orphaned owned panels. */
export function putAwaySelectedBoard(board: Board, selected: ReadonlySet<string>): Board {
  const next = [...selected].reduce((current, id) => removePart(current, id), board);
  return pruneOwned(next);
}

/** Duplicates `block` (with its swatches' owned panels) beside itself and returns the next board and copy ids. */
export function duplicateSelectedBoard(
  board: Board,
  block: SelectionBlock,
  view: { width: number; height: number },
  pitch: number,
  createId: (prefix: string) => string = newId
): { board: Board; selectedIds: ReadonlySet<string> } {
  const copy = unpackKit(kitOf(board, { id: 'copy', at: { x: 0, y: 0 }, parts: block.parts }, ''));
  const at = besideBlock(pitch, block.origin, block.span, view);
  const next: Board = {
    ...board,
    panels: [...board.panels, { id: createId('panel'), at, parts: copy.parts }, ...copy.panels]
  };
  return {
    board: next,
    selectedIds: new Set(copy.parts.map((part) => part.id))
  };
}

/** CSS pixels the selection's outline lies out from the selected parts. */
export const selectionPadding = 4;

/** Fallback footprint in CSS pixels for placing the Edit bar before ResizeObserver measures it. */
export const defaultEditBarWidth = 210;

/** Fallback height in CSS pixels for placing the Edit bar before ResizeObserver measures it. */
export const defaultEditBarHeight = 56;

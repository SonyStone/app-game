import {
  cellGap,
  dockedFrames,
  dockedLayout,
  findPart,
  frameAt,
  ownedFrame,
  ownedPanel,
  panelFrame,
  safeArea,
  type Board,
  type Panel,
  type Point,
  type Rect,
  type StretchResolver
} from './board';

/**
 * The panels of `board` on screen, in paint order, with where each lies: free panels including docked and floating
 * panels, then the open swatch's panel and the panels of the swatches it lies in, outermost first. While editing, an
 * open swatch without a panel shows an empty one to drop parts into. The panels in `pinned` keep cell (0, 0) at their
 * pinned origin. Docked panels occupy screen edges and shift overlapping free panels into `safeArea` without mutating
 * their stored `at`.
 */
export function visiblePanels(
  pitch: number,
  board: Board,
  open: string | undefined,
  editing: boolean,
  view: { width: number; height: number },
  pinned?: ReadonlyMap<string, Point>,
  stretch?: StretchResolver
) {
  const chain = [...openChain(board, open)].reverse();
  const owned = chain
    .map(
      (owner) =>
        ownedPanel(board, owner) ??
        (editing ? { id: `${owner}-panel`, owner, at: { x: 0, y: 0 }, parts: [] } : undefined)
    )
    .filter((panel): panel is Panel => panel !== undefined);
  const roots = board.panels.filter((panel) => panel.owner === undefined);
  const candidates = [...roots, ...owned];
  const candidateIds = new Set(candidates.map((panel) => panel.id));
  const available = (panel: Panel, seen = new Set<string>()): boolean => {
    if (!candidateIds.has(panel.id) || seen.has(panel.id)) {
      return false;
    }

    if (panel.owner === undefined) {
      return true;
    }

    seen.add(panel.id);
    const host = findPart(board, panel.owner)?.panel;
    return !!host && available(host, seen);
  };
  const panels = candidates.filter((panel) => available(panel));
  const docked = dockedFrames(pitch, board, view, editing, stretch);
  const area = safeArea(pitch, board, view, editing, stretch);

  const frames = new Map<string, ReturnType<typeof panelFrame>>();
  const layouts = new Map<string, Panel>();
  const layoutOf = (panel: Panel) => {
    const known = layouts.get(panel.id);
    if (known) {
      return known;
    }

    const derived = docked.get(panel.id)?.panel ?? dockedLayout(pitch, panel, view, stretch);
    layouts.set(panel.id, derived);
    return derived;
  };
  const frameOf = (panel: Panel, depth = 0): ReturnType<typeof panelFrame> => {
    const known = frames.get(panel.id);
    if (known) {
      return known;
    }

    const derived = layoutOf(panel);
    const host = board.panels.find((other) => other.parts.some((part) => part.id === panel.owner));
    const anchor = host?.parts.find((part) => part.id === panel.owner);
    const pin = pinned?.get(panel.id);
    let frame = pin
      ? frameAt(pitch, derived, pin, editing)
      : (docked.get(panel.id)?.frame ?? panelFrame(pitch, derived, view, editing, area, stretch));
    if (!pin && host && anchor && depth < 8) {
      const { origin } = frameOf(host, depth + 1);
      const at = { x: origin.x + anchor.cell.column * pitch, y: origin.y + anchor.cell.row * pitch };
      // Where the user put it from its swatch, kept inside `safeArea`; otherwise beside the swatch where there is room.
      frame = panel.offset
        ? keptInView(
            frameAt(pitch, derived, { x: at.x + panel.offset.column * pitch, y: at.y + panel.offset.row * pitch }),
            area
          )
        : ownedFrame(
            pitch,
            derived,
            {
              left: at.x,
              top: at.y,
              width: anchor.span.columns * pitch - cellGap,
              height: anchor.span.rows * pitch - cellGap
            },
            view,
            area
          );
    }

    frames.set(panel.id, frame);
    return frame;
  };

  return panels.map((panel) => ({ panel: layoutOf(panel), frame: frameOf(panel) }));
}

/** Refuses drops into any carried part's descendants, including blocks and malformed existing owner cycles. */
export function canDropParts(board: Board, panel: Panel, carried: ReadonlySet<string>) {
  const seen = new Set<string>();
  let current: Panel | undefined = panel;
  while (current?.owner !== undefined) {
    if (carried.has(current.owner) || seen.has(current.id)) {
      return false;
    }

    seen.add(current.id);
    current = findPart(board, current.owner)?.panel;
  }

  return true;
}

/** `frame` moved the least it takes to lie inside `bounds` with a 4 px ring margin, as far as it fits. */
function keptInView(frame: ReturnType<typeof panelFrame>, bounds: Rect) {
  const { rect, origin } = frame;
  const shift = (start: number, length: number, min: number, room: number) => {
    const margin = room >= length + ownedViewMargin * 2 ? ownedViewMargin : 0;
    const low = min + margin;
    const high = Math.max(low, min + room - margin - length);
    return Math.max(low, Math.min(start, high)) - start;
  };
  const x = shift(rect.left, rect.width, bounds.left, bounds.width);
  const y = shift(rect.top, rect.height, bounds.top, bounds.height);
  return {
    origin: { x: origin.x + x, y: origin.y + y },
    rect: { ...rect, left: rect.left + x, top: rect.top + y }
  };
}

/** Keeps an owned panel's accent ring clear of the viewport edge, matching `besideRect`. */
const ownedViewMargin = 4;

/** Swatch `open` and the swatches whose panels it lies in, innermost first; empty when nothing is open or it is gone. */
export function openChain(board: Board, open: string | undefined) {
  const chain = new Set<string>();
  for (let owner = open; owner !== undefined && !chain.has(owner);) {
    const found = findPart(board, owner);
    if (!found) {
      break;
    }

    chain.add(owner);
    owner = found.panel.owner;
  }

  return chain;
}

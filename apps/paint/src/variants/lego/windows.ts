import {
  besideRect,
  clamp,
  findPart,
  floatingGripHeight,
  frameAt,
  fromOrigin,
  ownedPanel,
  panelFrame,
  panelPadding,
  partsBounds,
  type Board,
  type Panel,
  type PanelFrame,
  type Part,
  type Point,
  type StretchResolver,
  type View
} from './board';
import { fitParts } from './fitParts';
import { boardTiles, capacity } from './layout';
import { penStand } from './penMenu';

/** A visible board surface paired with its computed pixel frame. */
export type VisiblePanelEntry = {
  panel: Panel;
  frame: PanelFrame;
  /** The pen menu as it was called, or a folder its parts opened in its place. */
  called?: true;
};

/**
 * Paint order is board, floating plates, the pen menu, then open folders from outermost to innermost. The pen
 * menu shows while `penMenu` is given: around that point, in board pixels, or as a floating plate in its own place while
 * the layout is edited. A folder one of its parts opens takes its place, as the brush library does.
 */
export function visiblePanels(
  pitch: number,
  board: Board,
  open: string | undefined,
  editing: boolean,
  view: View,
  stretch: StretchResolver = () => undefined,
  penMenu?: Point
) {
  const entries: VisiblePanelEntry[] = boardTiles(board, pitch, view, stretch);

  for (const panel of board.panels) {
    if (panel.floating && !panel.owner && (!panel.pen || (editing && penMenu))) {
      entries.push(container(panel, pitch, view, editing, entries));
    }
  }

  const menu = !editing && penMenu && board.panels.find((panel) => panel.pen);
  const called = menu ? [calledPanel(menu, pitch, view, penMenu, penStand)] : [];
  let folders = 0;

  for (const owner of [...openChain(board, open)].reverse()) {
    const host = [...entries, ...called].find((entry) => entry.frame.tiles.has(owner));
    const panel = ownedPanel(board, owner);

    if (!host) {
      break;
    }

    if (!panel && !editing) {
      continue;
    }

    folders++;
    entries.push(
      panel && host.panel.pen && host.called
        ? // The pen has left the menu for this folder, which comes to it instead of lying a menu's width away.
          calledPanel(panel, pitch, view, penMenu!, middleOf)
        : {
            ...container(
              panel ?? { owner, id: owner + '-panel', at: { x: 0, y: 0 }, parts: [] },
              pitch,
              view,
              editing,
              entries
            ),
            ...(host.called && { called: true })
          }
    );
  }

  if (!entries.some((entry) => entry.called)) {
    entries.splice(entries.length - folders, 0, ...called);
  }

  return entries;
}

/**
 * Frame a panel called to the pen, without a grip: its `stand`, in cells from its parts' origin, comes over `at`, or as
 * near as the whole panel fits the view.
 */
function calledPanel(
  stored: Panel,
  pitch: number,
  view: View,
  at: Point,
  stand: (parts: readonly Part[]) => Point
): VisiblePanelEntry {
  const parts = fitParts(fromOrigin(stored.parts), capacity(view.width, pitch), capacity(view.height, pitch));
  const plate = { ...stored, parts, floating: undefined };
  const { rect } = frameAt(pitch, plate, { x: 0, y: 0 });
  const { x, y } = stand(parts);

  return {
    called: true,
    panel: { ...stored, parts },
    frame: frameAt(pitch, plate, {
      x: clamp(at.x - x * pitch + rect.left, view.width - rect.width) - rect.left,
      y: clamp(at.y - y * pitch + rect.top, view.height - rect.height) - rect.top
    })
  };
}

function middleOf(parts: readonly Part[]): Point {
  const { column, row, columns, rows } = partsBounds(parts);
  return { x: column + columns / 2, y: row + rows / 2 };
}

/**
 * Frame a movable floating plate or owned folder as a fitted local grid. Stored parts are copied and fitted for the
 * current viewport without mutating the board record.
 */
export function container(
  stored: Panel,
  pitch: number,
  view: View,
  editing: boolean,
  entries: VisiblePanelEntry[]
): VisiblePanelEntry {
  const margin = stored.owner ? 4 : 0;
  const columns = capacity(view.width - 2 * margin, pitch);
  const rows = capacity(view.height - 2 * margin - (stored.floating ? floatingGripHeight : 0), pitch);
  const parts = fitParts(fromOrigin(stored.parts), columns, rows);
  const panel = { ...stored, parts };
  const host = panel.owner === undefined ? undefined : entries.find((e) => e.frame.tiles.has(panel.owner!));
  const tile = panel.owner === undefined ? undefined : host?.frame.tiles.get(panel.owner);
  // A folder of the pen menu's plate opens beside the whole plate, so that it covers none of it.
  const anchor =
    tile && host?.panel.pen ? { ...tile, left: host.frame.rect.left, width: host.frame.rect.width } : tile;

  if (!anchor) {
    return { panel, frame: panelFrame(pitch, panel, view, editing) };
  }

  const { rect } = frameAt(pitch, panel, { x: 0, y: 0 });
  const spot = panel.offset
    ? {
        x: anchor.left + panel.offset.column * pitch - panelPadding,
        y: anchor.top + panel.offset.row * pitch - panelPadding
      }
    : besideRect(anchor, rect, view);
  const inset = (n: number, limit: number) => clamp(n - margin, limit - margin * 2) + margin + panelPadding;

  return {
    panel,
    frame: frameAt(pitch, panel, {
      x: inset(spot.x, view.width - rect.width),
      y: inset(spot.y, view.height - rect.height)
    })
  };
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

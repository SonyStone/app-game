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
  type Board,
  type Panel,
  type PanelFrame,
  type StretchResolver,
  type View
} from './board';
import { fitParts } from './fitParts';
import { boardTiles, capacity } from './layout';

/** A visible board surface paired with its computed pixel frame. */
export type VisiblePanelEntry = { panel: Panel; frame: PanelFrame };

/** Paint order is board, floating plates, then open folders from outermost to innermost. */
export function visiblePanels(
  pitch: number,
  board: Board,
  open: string | undefined,
  editing: boolean,
  view: View,
  stretch: StretchResolver = () => undefined
) {
  const entries: VisiblePanelEntry[] = boardTiles(board, pitch, view, stretch);

  for (const panel of board.panels) {
    if (panel.floating && !panel.owner) {
      entries.push(container(panel, pitch, view, editing, entries));
    }
  }

  for (const owner of [...openChain(board, open)].reverse()) {
    if (!entries.some((e) => e.frame.tiles.has(owner))) {
      break;
    }

    const panel = ownedPanel(board, owner);

    if (panel || editing) {
      entries.push(
        container(
          panel ?? { owner, id: owner + '-panel', at: { x: 0, y: 0 }, parts: [] },
          pitch,
          view,
          editing,
          entries
        )
      );
    }
  }

  return entries;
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
  const anchor = panel.owner && entries.find((e) => e.frame.tiles.has(panel.owner!))?.frame.tiles.get(panel.owner);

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

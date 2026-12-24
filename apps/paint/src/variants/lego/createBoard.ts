import { createMemo, createSignal } from 'solid-js';
import { z } from 'zod';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import { settingsKeys } from '../../shared/settings/settingsStore';
import {
  cellGap,
  fromOrigin,
  panelPadding,
  partsBounds,
  pruneOwned,
  type Board,
  type Panel,
  type StretchResolver
} from './board';
import { createPartStorage, migrateParts, migrateWindows, storedPanel } from './partStorage';
import { swatchPanelParts } from './swatchPanelParts';

/**
 * A LEGO board remembered on this device under `key` (the user's own board by default).
 * Missing or hard-corrupt storage starts from `original` (`defaultBoard` by default) after backing up corrupt data
 * and telling `onSavingError` where. Malformed panels and parts remain on the board with safe stand-ins for the
 * fields this version cannot read, and those fields are stored back as they were. Storage failures keep the board until the page closes. `onSavingError`
 * reports refused or failed saves.
 *
 * A built-in workspace's board (`builtIn`) keeps only the user's edits under its key: `reset` removes them, so the
 * board follows the built-in's `original` as the app updates it. The user's own board resets by storing `original`.
 */
export function createBoard(
  onSavingError?: (message: string) => void,
  {
    key = settingsKeys.workspace.board,
    original = defaultBoard,
    builtIn = false,
    initialGrid
  }: { key?: string; original?: Board; builtIn?: boolean; initialGrid?: () => InitialGrid | undefined } = {}
) {
  // Drags build on the last write, so several in one event compose.
  const storage = createPartStorage(key, 'board', original, read, onSavingError);
  // Measure legacy grids once, without writing a migration or changing anchors on resize.
  const restored = createMemo(() => {
    const grid = initialGrid?.();
    const board = storage.initial;
    if (!grid || !storage.present()) {
      return board;
    }

    const panels = board.panels.flatMap((panel) => splitDock(panel, grid));
    return panels.length === board.panels.length ? board : { ...board, panels };
  });
  const store = createTransactionalStore<{ board?: Board }>({}, { shallow: true });
  const [edited, setEdited] = createSignal(storage.present());
  const setBoard = (next: Board) =>
    store.transact((draft) => {
      draft.board = next;
    });
  const set = (next: Board) => {
    setBoard(next);
    storage.write(next);
    setEdited(storage.present());
  };

  return {
    /** The board as published; reactive. */
    board: () => store.state.board ?? restored(),
    /** The board as last set, also within the event that set it; the published one in tracking scopes. */
    latest: () => store.read((s) => s.board) ?? restored(),
    /** Replaces the board and stores it. */
    set,
    /** Puts `original` back: stored for the user's own board, the stored edits removed for a built-in's. */
    reset() {
      if (!builtIn) {
        set(original);
        return;
      }

      setBoard(original);
      storage.clear();
      setEdited(storage.present());
    },
    /** Whether the device holds a stored board under the key: the user saved edits there. */
    edited
  };
}

/** First measured grid, used only to recover a stored dock spanning both edges. */
export type InitialGrid = { pitch: number; view: { width: number; height: number }; stretch: StretchResolver };

/**
 * Older side toolbars placed drops anywhere along the screen in one grid. Only split
 * a dock spanning the complete grid, across an empty row, with both runs on the dock
 * edge. Check both orientations because the device may have rotated since the save.
 */
function splitDock(panel: Panel, { pitch, view, stretch }: InitialGrid) {
  if (!panel.dock || panel.owner || panel.floating || panel.parts.some((part) => stretch(part.kind))) {
    return [panel];
  }

  const bounds = partsBounds(panel.parts);
  if (
    ![view.height, view.width].some(
      (length) => Math.floor((length - 2 * panelPadding + cellGap) / pitch) === bounds.rows
    )
  ) {
    return [panel];
  }

  // Walk up from the last occupied row to the first gap, keeping multi-row tiles intact.
  let start = bounds.row + bounds.rows;
  for (const part of [...panel.parts].sort((a, b) => b.cell.row + b.span.rows - a.cell.row - a.span.rows)) {
    if (part.cell.row + part.span.rows < start) {
      break;
    }

    start = Math.min(start, part.cell.row);
  }

  const top = panel.parts.filter((part) => part.cell.row < start);
  const bottom = panel.parts.filter((part) => part.cell.row >= start);
  const touchesSide = (part: Panel['parts'][number]) =>
    panel.dock === 'left'
      ? part.cell.column === bounds.column
      : part.cell.column + part.span.columns === bounds.column + bounds.columns;
  if (!top.some(touchesSide) || !bottom.some(touchesSide)) {
    return [panel];
  }

  return [
    { ...panel, dockY: 0, parts: top },
    {
      id: `${panel.id}-bottom-${bottom[0]!.id}`,
      dock: panel.dock,
      dockY: 1,
      at: { x: panel.dock === 'left' ? 0 : 1, y: 1 },
      parts: fromOrigin(bottom)
    }
  ];
}

const boardSchema = z.looseObject({ panels: z.array(storedPanel) });

/** Loads every panel and part independently, drops legacy workbench panels and appends panels from shared migrations. */
function read(data: unknown, version: number): Board {
  const board = boardSchema.parse(data);
  const added: Board['panels'] = [];
  const panels = board.panels
    .filter((panel) => !panel.bench)
    .map((panel) => {
      const result = migrateParts(panel.parts, version);
      added.push(...result.owned.map((entry) => ({ ...entry, id: `${entry.owner}-panel`, at: { x: 0, y: 0 } })));
      return { ...panel, ...(panel.id === 'brush-pins' ? { removeWhenEmpty: true as const } : {}), parts: result.parts };
    });

  const missing = added.filter((entry) => !panels.some((panel) => panel.owner === entry.owner));
  return pruneOwned(migrateWindows({ ...board, panels: [...panels, ...missing] }, version));
}

/** The default panel swatch `owner` opens, its part ids prefixed with the owner's to keep them unique. */
function swatchPanel(owner: string): Board['panels'][number] {
  return {
    id: `${owner}-panel`,
    at: { x: 0, y: 0 },
    owner,
    parts: swatchPanelParts.map((part) => ({ ...part, id: `${owner}-${part.id}` }))
  };
}

/**
 * The board a first visit sees, composed for a 28 px cell: on the left everything a sketch, a fill and
 * layers take, the brush group on top (the brush, the brush library and Brush settings, undo and redo and the size
 * beside them), the tools under it (the eraser, the lasso, the local undo, the fill and the transform) beside the file
 * commands; the color across the top (a swatch opening its panel of pickers, hue and brightness) and the size and
 * opacity standing on the right, in a mix of sizes that shows how a part changes as it grows. A part with a name is
 * as long as its name needs; a button without one keeps a single cell.
 */
export const defaultBoard: Board = {
  panels: [
    {
      id: 'tools',
      at: { x: 0.02, y: 0.12 },
      parts: [
        { id: 'soft', kind: 'preset:builtin:soft-round', cell: { column: 0, row: 0 }, span: { columns: 3, rows: 2 } },
        { id: 'undo', kind: 'action:undo', cell: { column: 3, row: 0 }, span: { columns: 1, rows: 1 } },
        { id: 'redo', kind: 'action:redo', cell: { column: 3, row: 1 }, span: { columns: 1, rows: 1 } },
        { id: 'brushes', kind: 'action:brushes', cell: { column: 0, row: 2 }, span: { columns: 3, rows: 1 } },
        { id: 'size-knob', kind: 'value:size', cell: { column: 3, row: 2 }, span: { columns: 1, rows: 1 } },
        { id: 'brush-editor', kind: 'action:brush-editor', cell: { column: 0, row: 3 }, span: { columns: 4, rows: 1 } },
        { id: 'eraser', kind: 'action:eraser', cell: { column: 0, row: 4 }, span: { columns: 3, rows: 1 } },
        { id: 'lasso', kind: 'action:lasso', cell: { column: 3, row: 4 }, span: { columns: 1, rows: 1 } },
        { id: 'local-undo', kind: 'action:local-undo', cell: { column: 0, row: 5 }, span: { columns: 4, rows: 1 } },
        { id: 'file', kind: 'action:file', cell: { column: 0, row: 6 }, span: { columns: 2, rows: 1 } },
        { id: 'fill', kind: 'action:fill', cell: { column: 2, row: 6 }, span: { columns: 1, rows: 1 } },
        { id: 'transform', kind: 'action:transform', cell: { column: 3, row: 6 }, span: { columns: 1, rows: 1 } }
      ]
    },
    {
      id: 'colors',
      at: { x: 0.3, y: 0.02 },
      parts: [
        { id: 'color', kind: 'color:swatch', cell: { column: 0, row: 0 }, span: { columns: 3, rows: 2 } },
        { id: 'hue', kind: 'value:hue', cell: { column: 3, row: 0 }, span: { columns: 6, rows: 1 } },
        { id: 'brightness', kind: 'value:brightness', cell: { column: 3, row: 1 }, span: { columns: 6, rows: 1 } }
      ]
    },
    {
      id: 'stroke',
      at: { x: 0.99, y: 0.56 },
      parts: [
        { id: 'size', kind: 'value:size', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 5 } },
        { id: 'opacity', kind: 'value:opacity', cell: { column: 1, row: 0 }, span: { columns: 1, rows: 5 } }
      ]
    },
    swatchPanel('color'),
    {
      id: 'layers-strip',
      at: { x: 0.99, y: 0.12 },
      parts: [{ id: 'layers-strip', kind: 'layers:strip', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 8 } }]
    }
  ]
};

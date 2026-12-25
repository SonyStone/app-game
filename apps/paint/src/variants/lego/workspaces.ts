import { getOwner, runWithOwner } from 'solid-js';
import { z } from 'zod';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import { decodeSetting, jsonSetting, settingsKeys, settingsStore, workspaceBoardKey } from '../../shared/settings/settingsStore';
import type { Board, Panel, Part, StretchResolver } from './board';
import { createBoard, defaultBoard, type InitialGrid } from './createBoard';
import { layersPanelParts } from './layersPanelParts';
import { penMenuBoard, withoutPenMenu } from './penMenu';
import { swatchPanelParts } from './swatchPanelParts';

/**
 * Workspaces: named boards the user switches between, each kept and edited on its own. Two are built in and look like
 * programs people know, so a first visit shows a familiar layout rather than a pile of parts: Photoshop-like and
 * Procreate-like. The third, Custom, is the user's own board, the one LEGO kept before workspaces existed. Edits to a
 * built-in are kept apart from Custom and from each other, and resetting a built-in brings back its original.
 *
 * Every built-in includes the Options part (`action:options`), the way into Menu and so to the other
 * workspaces; nothing on the board is permanent, and a Back with nothing open opens that menu as well.
 *
 * Beside them the user keeps workspaces of their own: `saveAs` copies the shown board under a name, and from then on the
 * copy is edited like any other. One removed can be brought back until the page closes; the next start forgets its board.
 *
 * The pen menu is stored once for all of them and joins the shown board, so that parts move between the two as between
 * any plates of a board.
 */
export function createWorkspaces(
  onSavingError?: (message: string) => void,
  /** Whether the device's primary pointer is coarse, which picks a new user's first workspace. */
  coarse: () => boolean = coarsePointer,
  initialGrid?: () => InitialGrid | undefined
) {
  const choice = readChoice(coarse);
  const owner = getOwner();
  const boards = new Map<WorkspaceId, ReturnType<typeof createBoard>>(
    workspaceList.map((workspace) => [
      workspace.id,
      workspace.id === 'custom'
        ? createBoard(onSavingError, { initialGrid })
        : createBoard(onSavingError, {
            key: workspaceKey(workspace.id),
            original: workspace.board,
            builtIn: true,
            initialGrid
          })
    ])
  );
  const boardOf = (id: WorkspaceId) => boards.get(id)!;
  const openSaved = (id: SavedWorkspaceId, original: Board = defaultBoard) =>
    boards.set(id, createBoard(onSavingError, { key: workspaceKey(id), original, initialGrid }));
  choice.saved.forEach(({ id }) => openSaved(id));
  const penMenu = createBoard(onSavingError, { key: 'pen-menu', original: penMenuBoard, builtIn: true });
  const joined = createBoardJoin();
  const store = createTransactionalStore<{ active: WorkspaceId; saved: readonly SavedWorkspace[] }>(
    { active: choice.active, saved: choice.saved },
    { shallow: true }
  );
  /** The workspace shown, as published; reactive. */
  const active = () => store.state.active;
  /** The workspace shown, a switch made earlier in this event included; the published one in tracking scopes. */
  const activeNow = () => store.read((s) => s.active);
  let envelope = choice.envelope;
  /** Keeps the record with `changes` on the device; what cannot be kept lasts until the page closes, and is reported. */
  const keep = (changes: { active?: WorkspaceId; saved?: readonly SavedWorkspace[]; removed?: readonly string[] }) => {
    const { saved, ...rest } = changes;
    const next = {
      ...envelope,
      version: choiceVersion,
      active: activeNow(),
      ...rest,
      ...(saved && { saved: saved.map(({ id, name }) => ({ id, name })) })
    };

    if (!choice.writable || !writeChoice(next)) {
      onSavingError?.(choiceMessage);
      return;
    }

    envelope = next;
  };
  /** Removed in this session, so that their boards are still there to bring back. */
  const removed = new Map<SavedWorkspaceId, { workspace: SavedWorkspace; index: number }>();

  if (choice.removed.length > 0 && choice.writable) {
    choice.removed.forEach((id) => settingsStore.remove(workspaceKey(id)));
    const { removed: _, ...rest } = envelope;
    envelope = rest;
    writeChoice({ ...envelope, active: choice.storedActive });
  }

  if (choice.fresh) {
    // The first choice is kept at once, so a later stored board cannot change which workspace counts as the start.
    writeChoice({ ...envelope, version: choiceVersion, active: choice.active });
  }

  /** Shows workspace `id` and keeps the choice, with `changes` to the record made along with it. */
  function show(id: WorkspaceId, changes: Omit<Parameters<typeof keep>[0], 'active'> = {}) {
    store.transact((draft) => {
      draft.active = id;
      if (changes.saved) {
        draft.saved = changes.saved;
      }
    });
    keep({ ...changes, active: id });
  }

  const savedNow = () => store.read((s) => s.saved);
  const removedIds = () => [...removed.keys()];

  return {
    /** The workspaces in the order they are offered: the built-ins, Custom, then the user's own; reactive. */
    list: (): readonly WorkspaceEntry[] => [...workspaceList, ...savedNow()],
    /** The workspace the board shows. */
    active,
    /**
     * The board the editor shows and edits: the active workspace's. `latest`, `set` and `reset` follow a switch made
     * earlier in the same event.
     */
    board: {
      board: () => joined.join(boardOf(active()).board(), penMenu.board()),
      latest: () => joined.join(boardOf(activeNow()).latest(), penMenu.latest()),
      set(next: Board) {
        const board = boardOf(activeNow());
        const parts = joined.split(next, board.latest(), penMenu.latest());
        if (parts.board !== board.latest()) {
          board.set(parts.board);
        }

        if (parts.menu !== penMenu.latest()) {
          penMenu.set(parts.menu);
        }
      },
      reset: () => boardOf(activeNow()).reset()
    } satisfies BoardStore,
    /** The pen menu all workspaces share: whether the user changed it, and putting the original back. */
    penMenu: { edited: penMenu.edited, reset: penMenu.reset },
    /** Workspace `id`'s board as it is now, edits included, without the pen menu. */
    boardOf: (id: WorkspaceId) => boardOf(id).board(),
    /** Whether the user's edits to workspace `id` are stored on the device; a saved workspace is the user's own whole. */
    edited: (id: WorkspaceId) => !isSaved(id) && boardOf(id).edited(),
    /**
     * Shows workspace `id` and keeps the choice on the device. A refused write keeps the choice until the page closes
     * and reports through `onSavingError`. An id that is no workspace, as one removed, changes nothing.
     */
    switchTo(id: WorkspaceId) {
      if (id !== activeNow() && [...workspaceList, ...savedNow()].some((workspace) => workspace.id === id)) {
        show(id);
      }
    },
    /** Restores workspace `id`'s original board: a built-in's as shipped, Custom's as a first visit had it. */
    reset: (id: WorkspaceId) => boardOf(id).reset(),
    /**
     * Keeps a copy of the shown board as a new workspace and shows it; the workspace it was made from stays as it is.
     * Without `name` it is "My workspace", numbered past the first. Gives the new workspace's id.
     */
    saveAs(name?: string): SavedWorkspaceId {
      const board = boardOf(activeNow()).latest();
      const saved = savedNow();
      const id: SavedWorkspaceId = `${savedPrefix}${crypto.randomUUID()}`;
      runWithOwner(owner, () => openSaved(id, board));
      boardOf(id).set(board);
      const label = name?.trim() || freeName(saved.map((workspace) => workspace.name));
      show(id, { saved: [...saved, savedWorkspace(id, label)] });
      return id;
    },
    /** Names a saved workspace; a blank name changes nothing. */
    rename(id: SavedWorkspaceId, name: string) {
      const label = name.trim();
      if (!label) {
        return;
      }

      const saved = savedNow().map((workspace) => (workspace.id === id ? savedWorkspace(id, label) : workspace));
      store.transact((draft) => {
        draft.saved = saved;
      });
      keep({ saved });
    },
    /** Takes a saved workspace away, showing the first built-in in place of the shown one; `restore` brings it back. */
    remove(id: SavedWorkspaceId) {
      const saved = savedNow();
      const index = saved.findIndex((workspace) => workspace.id === id);
      if (index < 0) {
        return;
      }

      removed.set(id, { workspace: saved[index]!, index });
      show(id === activeNow() ? workspaceList[0].id : activeNow(), {
        saved: saved.filter((workspace) => workspace.id !== id),
        removed: removedIds()
      });
    },
    /** Brings back a workspace removed since the page opened, in its old place, and shows it. */
    restore(id: SavedWorkspaceId) {
      const entry = removed.get(id);
      if (!entry) {
        return;
      }

      removed.delete(id);
      const saved = [...savedNow()];
      saved.splice(entry.index, 0, entry.workspace);
      show(id, { saved, removed: removedIds() });
    }
  };
}

/**
 * Shows a workspace's board and the pen menu as one board and takes an edited one apart again. The same two boards give
 * the same joined board, and a side an edit left alone comes back as it was, so nothing is stored or drawn for it. A board without a pen menu, as
 * one built elsewhere, leaves the menu alone.
 */
function createBoardJoin() {
  const made = new WeakMap<Board, WeakMap<Board, Board>>();

  function keep(board: Board, menu: Board, whole: Board) {
    const byMenu = made.get(board) ?? new WeakMap<Board, Board>();
    made.set(board, byMenu.set(menu, whole));
    return whole;
  }

  return {
    join: (board: Board, menu: Board) =>
      made.get(board)?.get(menu) ?? keep(board, menu, { ...board, panels: [...board.panels, ...menu.panels] }),
    split(whole: Board, board: Board, menu: Board) {
      if (!whole.panels.some((panel) => panel.pen)) {
        return { board: whole, menu };
      }

      const own = withoutPenMenu(whole);
      const called = whole.panels.filter((panel) => !own.panels.includes(panel));
      const next = {
        board: samePanels(own.panels, board.panels) ? board : own,
        menu: samePanels(called, menu.panels) ? menu : { ...menu, panels: called }
      };
      keep(next.board, next.menu, whole);
      return next;
    }
  };
}

function samePanels(a: readonly Panel[], b: readonly Panel[]) {
  return a.length === b.length && a.every((panel, index) => panel === b[index]);
}

/** What the editor reads and writes of a board: its signal, the last write within an event, and its commands. */
export type BoardStore = {
  board: () => Board;
  latest: () => Board;
  set: (next: Board) => void;
  reset: () => void;
};

/** The workspaces as `createWorkspaces` makes them. */
export type Workspaces = ReturnType<typeof createWorkspaces>;

/**
 * What the lists of workspaces and the Workspace part use: the workspaces and their commands, with `switchTo` as the
 * editor wraps it (closing what is open over the board first), and the view's size the miniatures are drawn for.
 */
export type WorkspaceControls = Pick<
  Workspaces,
  'list' | 'active' | 'boardOf' | 'edited' | 'switchTo' | 'reset' | 'saveAs' | 'rename' | 'remove' | 'restore'
> & {
  /** The view's size, which the miniatures draw the boards at. */
  view: () => { width: number; height: number };
  /** The pen menu shared by the workspaces: whether the user changed it, and putting the original back. */
  penMenu?: Workspaces['penMenu'];
  /** Which parts stretch when docked, as the miniatures draw them: the part registry's `partStretch`. */
  stretch: StretchResolver;
};

/**
 * Photoshop's layout at the reference cells: in the corner the menu, under it the tools in a column docked to the left edge (move, lasso, the brush,
 * the eraser, the fill, and the local undo where Photoshop has its History Brush); along the top the options strip, starting with the file commands, then the brush's own options as
 * Photoshop's options bar has them (the brush library, Brush settings, then size and opacity as numbers that a drag
 * scrubs, as Photoshop's fields are) with undo and redo; the view's
 * zoom, rotation, full screen and Zen mode at the bottom left, where Photoshop shows the zoom; and on the right edge, docked, the
 * color (fore/back, the clear color, hex and a picker) over the active layer's blend mode and opacity and the layers in their wide tree look, which take every row left. The right
 * column is six cells wide, so the tree has its 160 px from a 24 px cell up. Free panels lie at fractions of the view's
 * corners, so they keep their corners as the view turns; the top strip has room between the docked columns of an
 * upright 909 px tablet at a 44 px cell.
 */
export const photoshopBoard: Board = {
  panels: [
    {
      id: 'ps-tools',
      at: { x: 0, y: 0 },
      dock: 'left',
      parts: [
        part('ps-menu', 'action:options', 0, 0),
        part('ps-move', 'action:transform', 0, 1),
        part('ps-lasso', 'action:lasso', 0, 2),
        part('ps-brush', 'preset:builtin:soft-round', 0, 3),
        part('ps-eraser', 'action:eraser', 0, 4),
        part('ps-fill', 'action:fill', 0, 5),
        part('ps-history', 'action:local-undo', 0, 6)
      ]
    },
    {
      id: 'ps-options',
      at: { x: 0, y: 0 },
      parts: [
        part('ps-file', 'action:file', 0, 0),
        part('ps-brushes', 'action:brushes', 1, 0),
        part('ps-brush-settings', 'action:brush-editor', 2, 0),
        { ...part('ps-size', 'value:size', 3, 0, 3), looks: { '3x1': 'number' } },
        { ...part('ps-opacity', 'value:opacity', 6, 0, 3), looks: { '3x1': 'number' } },
        part('ps-undo', 'action:undo', 9, 0),
        part('ps-redo', 'action:redo', 10, 0)
      ]
    },
    {
      id: 'ps-view',
      at: { x: 0, y: 1 },
      parts: [
        part('ps-zoom', 'action:zoom', 0, 0, 2),
        part('ps-rotation', 'action:rotation', 2, 0, 2),
        part('ps-fullscreen', 'action:fullscreen', 4, 0),
        part('ps-zen', 'action:zen', 5, 0)
      ]
    },
    {
      id: 'ps-panels',
      at: { x: 1, y: 0 },
      dock: 'right',
      parts: [
        part('ps-colors', 'color:pair', 0, 0, 2),
        part('ps-clear', 'color:clear', 2, 0),
        part('ps-hex', 'color:hex', 3, 0, 3),
        part('ps-picker', 'color:wheel', 0, 1, 6, 6),
        part('ps-blend', 'layers:blend', 0, 7, 3),
        { ...part('ps-layer-opacity', 'value:layer-opacity', 3, 7, 2), looks: { '2x1': 'number' } },
        part('ps-adjust', 'layers:adjust', 5, 7),
        part('ps-layers', 'layers:strip', 0, 8, 6, 8)
      ]
    }
  ]
};

/**
 * Where Procreate-like's six-cell-wide popovers lie from their one-cell button in the top bar: under the bar, a cell's
 * gap below it, their right edge under the button's. Declared before the board that reads it as it is made.
 */
const dropDown = { column: -5, row: 2 };

/**
 * Procreate's layout: a slim bar across the top, at its left the menu, the file commands, the selection and transform tools, undo and
 * redo and Zen mode, at its right the brush library, the eraser, the layers button and the color swatch, as Procreate orders them;
 * and on the left edge the size slider over the opacity slider, as Procreate's sidebar, with the clear color between
 * them, where Procreate has the button the free hand holds while the pen draws. Nothing else lies on the canvas: the layers button opens the layers in their wide tree look, and the swatch the pickers, each dropping down
 * under the bar with its right edge under the button, as Procreate's popovers do.
 */
export const procreateBoard: Board = {
  panels: [
    {
      id: 'pc-actions',
      at: { x: 0, y: 0 },
      parts: [
        part('pc-menu', 'action:options', 0, 0),
        part('pc-file', 'action:file', 1, 0),
        part('pc-lasso', 'action:lasso', 2, 0),
        part('pc-transform', 'action:transform', 3, 0),
        part('pc-undo', 'action:undo', 4, 0),
        part('pc-redo', 'action:redo', 5, 0),
        part('pc-zen', 'action:zen', 6, 0)
      ]
    },
    {
      id: 'pc-tools',
      at: { x: 1, y: 0 },
      parts: [
        part('pc-brushes', 'action:brushes', 0, 0),
        part('pc-eraser', 'action:eraser', 1, 0),
        part('pc-layers', 'layers:opener', 2, 0),
        part('pc-color', 'color:swatch', 3, 0)
      ]
    },
    {
      id: 'pc-sliders',
      at: { x: 0, y: 0.22 },
      parts: [
        part('pc-size', 'value:size', 0, 0, 1, 6),
        part('pc-clear', 'color:clear', 0, 6),
        part('pc-opacity', 'value:opacity', 0, 7, 1, 6)
      ]
    },
    ownedPanel('pc-layers', layersPanelParts, dropDown),
    ownedPanel('pc-color', swatchPanelParts, dropDown)
  ]
};

/** The workspaces in the order the lists offer them; `short` is the name where the full one does not fit. */
export const workspaceList = [
  { id: 'photoshop', name: 'Photoshop-like', short: 'Photoshop', board: photoshopBoard },
  { id: 'procreate', name: 'Procreate-like', short: 'Procreate', board: procreateBoard },
  { id: 'custom', name: 'Custom', short: 'Custom', board: defaultBoard }
] as const satisfies readonly { id: string; name: string; short: string; board: Board }[];

/** A workspace's identifier, as stored in the choice. */
export type WorkspaceId = BuiltInWorkspaceId | SavedWorkspaceId;

/** Identifies a workspace every device has. */
export type BuiltInWorkspaceId = (typeof workspaceList)[number]['id'];

/** Identifies a workspace the user saved. */
export type SavedWorkspaceId = `${typeof savedPrefix}${string}`;

/** A workspace as the lists show it; `short` is the name where the full one does not fit. */
export type WorkspaceEntry = { readonly id: WorkspaceId; readonly name: string; readonly short: string };

type SavedWorkspace = WorkspaceEntry & { readonly id: SavedWorkspaceId };

/** Whether `id` names a workspace the user saved, which can be renamed and removed. */
export function isSaved(id: string): id is SavedWorkspaceId {
  return id.startsWith(savedPrefix);
}

const savedPrefix = 'saved-';

function savedWorkspace(id: SavedWorkspaceId, name: string): SavedWorkspace {
  return { id, name, short: name };
}

/** "My workspace", or with the first free number after it. */
function freeName(taken: readonly string[]) {
  const base = 'My workspace';
  let name = base;
  for (let number = 2; taken.includes(name); number += 1) {
    name = `${base} ${number}`;
  }

  return name;
}

/** The settings key for the board of a workspace other than Custom: a built-in's edits, or a saved one whole. */
export function workspaceKey(id: Exclude<WorkspaceId, 'custom'>) {
  return workspaceBoardKey(id);
}

/** The key the active workspace is kept under, as `{ version, active }` plus any fields a later version adds. */
export const choiceKey = settingsKeys.workspace.choice;

/** Whether the device's primary pointer is a finger, as on a tablet or phone; false where it cannot be told. */
export function coarsePointer() {
  try {
    return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}

const choiceVersion = 1;
const choiceMessage = "The workspace choice can't be saved on this device.";

/**
 * The stored choice. Without one, a device that already keeps a Custom board is an existing user's: their
 * board is Custom and stays in front. A new user starts in Procreate-like on a touch device and in Photoshop-like
 * otherwise. A corrupt choice is made anew; a choice a newer version stored is read but never overwritten, and one it
 * names that this version does not know shows Custom.
 */
function readChoice(coarse: () => boolean): {
  active: WorkspaceId;
  /** The active workspace as stored, which this version may not know. */
  storedActive: string;
  saved: readonly SavedWorkspace[];
  /** Workspaces removed before, whose boards are still stored. */
  removed: readonly SavedWorkspaceId[];
  envelope: Record<string, unknown>;
  writable: boolean;
  fresh: boolean;
} {
  const raw = settingsStore.readRaw(choiceKey);
  if (raw === undefined) {
    const active = firstWorkspace(coarse);
    return { active, storedActive: active, saved: [], removed: [], envelope: {}, writable: false, fresh: false };
  }

  const record = decodeSetting(workspaceChoice, raw);
  if (record) {
    const choice = {
      record,
      active: record.active,
      saved: storedSaved.parse(record.saved).filter((entry) => entry !== null),
      removed: storedRemoved.parse(record.removed).filter((id) => id !== null)
    };
    const saved = choice.saved.map(({ id, name }) => savedWorkspace(id, name));
    const known = [...workspaceList, ...saved].find((workspace) => workspace.id === choice.active)?.id;
    return {
      active: known ?? 'custom',
      storedActive: choice.active,
      saved,
      removed: choice.removed,
      envelope: choice.record,
      writable: (choice.record.version ?? choiceVersion) <= choiceVersion,
      fresh: false
    };
  }

  const existing = settingsStore.readRaw(settingsKeys.workspace.board) != null;
  const active = existing ? 'custom' : firstWorkspace(coarse);
  return { active, storedActive: active, saved: [], removed: [], envelope: {}, writable: true, fresh: true };
}

/** A new user's first workspace by the device's pointer. */
function firstWorkspace(coarse: () => boolean): BuiltInWorkspaceId {
  return coarse() ? 'procreate' : 'photoshop';
}

const storedChoice = z.looseObject({ version: z.number().int().min(1).optional(), active: z.string() });

const workspaceChoice = jsonSetting(choiceKey, undefined, (data) => {
  const parsed = storedChoice.safeParse(data);
  return parsed.success ? parsed.data : undefined;
});

const savedId = z.templateLiteral([savedPrefix, z.string().min(1)]);
/** The user's workspaces in the record; unreadable entries are left out, never the whole record. */
const storedSaved = z.array(z.object({ id: savedId, name: z.string() }).nullable().catch(null)).catch([]);
const storedRemoved = z.array(savedId.nullable().catch(null)).catch([]);

/** Keeps the record on the device; false when storage refused it. */
function writeChoice(record: Record<string, unknown> & { active: string }) {
  return settingsStore.write(workspaceChoice, record);
}

/** A part of a built-in board, one cell unless `columns` and `rows` say more. */
function part(id: string, kind: string, column: number, row: number, columns = 1, rows = 1): Part {
  return { id, kind, cell: { column, row }, span: { columns, rows } };
}

/** The panel part `owner` opens at `offset` from it, its part ids prefixed with the owner's to keep them unique. */
function ownedPanel(owner: string, parts: readonly Part[], offset?: Panel['offset']): Panel {
  return {
    id: `${owner}-panel`,
    at: { x: 0, y: 0 },
    owner,
    ...(offset && { offset }),
    parts: parts.map((child) => ({ ...child, id: `${owner}-${child.id}` }))
  };
}

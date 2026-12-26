import type { Point, Rect } from './board';
import type { Popup } from './parts/definition';
import type { CatalogTarget } from './PartsTray';

/**
 * The LEGO studio's UI state after `event`: which layout mode the board is in, which modal dialogs are open in
 * browser top-layer order, the open swatch panel and popup, the pen menu, Zen mode, and whether the ABR viewer's lazy content stays mounted.
 * Pure: returns `state` itself when the event changes nothing, so a caller can tell a handled event by identity.
 *
 * Rules:
 * - Opening a closed modal appends it on top; opening an open one updates its payload in place, never restacking it.
 * - Closing the brush studio drops its measurement with it; `openPen` starts on the Pen page only on a new open, and
 *   a measurement request is accepted while the studio is already open.
 * - An ordinary ABR viewer close keeps its lazy content mounted for a fast reopen; `abrViewerFailed` (its region
 *   boundary's Close) unmounts it.
 * - Showing the popup that is open, with the same payload over the same rectangle, changes nothing, however the
 *   caller built the event's objects.
 * - A kept popup (`keepPopup`) stays while the canvas is drawn on, until Done, Escape, another popup or a swatch panel.
 * - Options and the ABR viewer close the popup as they open.
 * - The brush panel stays while the drawing and the board are used, until Done, Escape or its own control; Zen mode, a workspace
 *   switch and edit mode close it, as they close the popup.
 * - A workspace switch closes the popup and the swatch panel, keeping edit mode and Menu.
 * - Entering or leaving edit mode closes the popup, the swatch panel and Menu.
 * - The pen menu opens with nothing else over the board but a kept popup, and closes with a change of edit mode, a
 *   workspace switch and, while the board is used, any modal opening. Editing from Zen mode starts with its plate out.
 * - Zen mode hides the board, so it closes what is open over it, and leaves edit mode; edit mode shows the board and
 *   gives the drawing back to Zen mode when it ends.
 * - `closeTopmost` (Escape and Back) closes the topmost modal, else the popup, else the swatch panel, else the pen menu,
 *   else edit mode. It never ends Zen mode: Escape is pressed to cancel work on the drawing.
 */
export function reduceLegoUi(state: LegoUi, event: LegoUiEvent): LegoUi {
  switch (event.type) {
    case 'openCatalog':
      return openModal(state, { kind: 'catalog', target: event.target });

    case 'openOptions':
      return openModal(withoutPopup(state), { kind: 'catalog', target: 'interface' });

    case 'closeCatalog':
      return closeModal(state, 'catalog');

    case 'openBrushStudio': {
      const open = openLegoModal(state, 'brushStudio');
      return openModal(state, { kind: 'brushStudio', startOnPen: false, measuring: open?.measuring ?? false });
    }

    case 'openPen': {
      const open = openLegoModal(state, 'brushStudio');
      if (open) {
        return event.measure && !open.measuring ? openModal(state, { ...open, measuring: true }) : state;
      }

      return openModal(state, { kind: 'brushStudio', startOnPen: true, measuring: event.measure });
    }

    case 'setMeasuring': {
      const open = openLegoModal(state, 'brushStudio');
      return open && open.measuring !== event.measuring ? openModal(state, { ...open, measuring: event.measuring }) : state;
    }

    case 'closeBrushStudio':
      return closeModal(state, 'brushStudio');

    case 'openAbrViewer': {
      const opened = openModal(withoutPopup(state), { kind: 'abrViewer' });
      return opened.abrMounted ? opened : { ...opened, abrMounted: true };
    }

    case 'closeAbrViewer':
      return closeModal(state, 'abrViewer');

    case 'abrViewerFailed': {
      const closed = closeModal(state, 'abrViewer');
      return closed.abrMounted ? { ...closed, abrMounted: false } : closed;
    }

    case 'enterEdit':
      return setLayout(state, 'editing');

    case 'exitEdit':
      return setLayout(state, 'live');

    case 'switchWorkspace':
      return withoutBrushPanel(withoutPenMenu(withoutPanel(withoutPopup(state))));

    case 'showPopup':
      return samePopup(state.popup, event.popup) ? state : { ...state, popup: event.popup };

    case 'keepPopup':
      return state.popup && !state.popup.kept ? { ...state, popup: { ...state.popup, kept: true } } : state;

    case 'closePopup':
      return withoutPopup(state);

    case 'toggleBrushPanel': {
      const { page, anchor } = event;
      if (state.brushPanel?.page === page) {
        return withoutBrushPanel(state);
      }

      return {
        ...withoutPenMenu(withoutPanel(withoutPopup(state))),
        brushPanel: { page, anchor: state.brushPanel?.anchor ?? anchor }
      };
    }

    case 'closeBrushPanel':
      return withoutBrushPanel(state);

    case 'setOpenPanel':
      if (state.openPanel === event.owner) {
        return state;
      }

      return { ...(event.owner !== undefined && state.popup?.kept ? withoutPopup(state) : state), openPanel: event.owner };

    case 'togglePenMenu':
      if (state.penMenu) {
        return state.openPanel === undefined ? withoutPenMenu(state) : withoutPanel(state);
      }

      return { ...withoutPanel(state.popup?.kept ? state : withoutPopup(state)), penMenu: event.at };

    case 'closePenMenu':
      return withoutPenMenu(state);

    case 'toggleZen':
      return { ...withoutPenMenu(setLayout(state, 'live')), zen: !state.zen };

    case 'closeTopmost':
      return closeTopmost(state);
  }
}

/** The LEGO studio's UI state; see `reduceLegoUi`. Draft boards, drags and selection stay with `BoardView`. */
export type LegoUi = {
  /** Whether the board is used (`live`) or arranged (`editing`). */
  layout: 'live' | 'editing';
  /** Open modal dialogs, bottom to top, matching the browser top layer. */
  modals: readonly LegoModal[];
  /** The swatch part whose panel is open. */
  openPanel: string | undefined;
  /** Where the pen menu was called, in board pixels, while it is open; in edit mode it lies in its own place. */
  penMenu: Point | undefined;
  /** Zen mode: the board is hidden and only the pen menu shows, where it is called. */
  zen: boolean;
  /** The popup over the board and the rectangle of the part it opened from. */
  popup: LegoPopup | undefined;
  /** The brush panel's page while it is open, and what called it; see `BrushPanel`. */
  brushPanel: { page: 'library' | 'settings'; anchor?: Rect } | undefined;
  /** Whether the ABR viewer's lazy content is mounted, open or kept closed after its first open. */
  abrMounted: boolean;
};

/** A modal dialog with what it opened on. */
export type LegoModal =
  /** Menu on `target`'s section. */
  | { kind: 'catalog'; target: CatalogTarget }
  /** The brush studio, opened on its Pen page or not, running pen calibration or not. */
  | { kind: 'brushStudio'; startOnPen: boolean; measuring: boolean }
  /** The ABR brush file viewer. */
  | { kind: 'abrViewer' };

/** Modal dialog identifiers, in `LegoUi.modals` order; Escape and Back close the last first. */
export type LegoModalName = LegoModal['kind'];

/** An open popup and the client rectangle of the part it opened from. */
export type LegoPopup = {
  popup: Popup;
  rect: DOMRect;
  /**
   * The control that opened the popup, when pressing it again asks for the same popup: an outside press on it does not
   * close the popup first. It lives and dies with the popup, so a later popup never inherits it. Absent for popups
   * opened without a control, such as by the debug host.
   */
  opener?: Element;
  /** Lies over this point, in board pixels, instead of beside `rect`: the popup takes the place of the pen menu. */
  at?: Point;
  /** Stays open while the user draws or uses the board, as a companion of the drawing. */
  kept?: boolean;
};

/** What can happen to the LEGO studio's UI; see `reduceLegoUi`. */
export type LegoUiEvent =
  | { type: 'openCatalog'; target: CatalogTarget }
  /** Menu on its Interface section, as the Options part and File → Options open it. */
  | { type: 'openOptions' }
  | { type: 'closeCatalog' }
  /** The brush studio, on its first page. */
  | { type: 'openBrushStudio' }
  /** The brush studio on its Pen page, as the pressure parts open it; `measure` runs the calibration steps. */
  | { type: 'openPen'; measure: boolean }
  /** The studio's Pen page starting or ending calibration; ignored while the studio is closed. */
  | { type: 'setMeasuring'; measuring: boolean }
  | { type: 'closeBrushStudio' }
  | { type: 'openAbrViewer' }
  | { type: 'closeAbrViewer' }
  /** The viewer's region boundary closed after a failure: the viewer unmounts. */
  | { type: 'abrViewerFailed' }
  | { type: 'enterEdit' }
  | { type: 'exitEdit' }
  /** The active workspace is about to change. */
  | { type: 'switchWorkspace' }
  | { type: 'showPopup'; popup: LegoPopup }
  /** Keeps the open popup beside the drawing: an outside press no longer closes it. */
  | { type: 'keepPopup' }
  /** Closes the popup, as Done, an outside press or its region boundary does. */
  | { type: 'closePopup' }
  /** Opens the brush panel on `page` beside `anchor`, or closes it when it shows that page; a page change keeps its place. */
  | { type: 'toggleBrushPanel'; page: 'library' | 'settings'; anchor?: Rect }
  | { type: 'closeBrushPanel' }
  | { type: 'setOpenPanel'; owner: string | undefined }
  /** Calls the pen menu to `at`, in board pixels, puts the open one away, or goes back to it from its folder. */
  | { type: 'togglePenMenu'; at: Point }
  | { type: 'closePenMenu' }
  | { type: 'toggleZen' }
  /** Escape or Back: closes the topmost thing open, or nothing. */
  | { type: 'closeTopmost' };

/**
 * Whether a panel lies over the drawing that a press on the drawing puts away: a popup, a swatch's panel or the pen
 * menu. A popup kept beside the drawing stays, and a note only tells something.
 */
export function coversDrawing(state: LegoUi) {
  const popup = state.popup && !state.popup.kept && state.popup.popup.kind !== 'note';
  return state.layout === 'live' && (!!popup || state.openPanel !== undefined || state.penMenu !== undefined);
}

/** The UI as the studio opens: live, nothing open. */
export const initialLegoUi: LegoUi = {
  layout: 'live',
  modals: [],
  openPanel: undefined,
  penMenu: undefined,
  zen: false,
  popup: undefined,
  brushPanel: undefined,
  abrMounted: false
};

/** The open modal of `kind`, with its payload, or `undefined` while it is closed. */
export function openLegoModal<Kind extends LegoModalName>(
  state: LegoUi,
  kind: Kind
): Extract<LegoModal, { kind: Kind }> | undefined {
  return state.modals.find((modal): modal is Extract<LegoModal, { kind: Kind }> => modal.kind === kind);
}

/** Opens `modal` on top, or updates the open one of its kind in place. */
function openModal(state: LegoUi, modal: LegoModal): LegoUi {
  const index = state.modals.findIndex((open) => open.kind === modal.kind);
  if (index === -1) {
    return { ...(state.layout === 'live' ? withoutPenMenu(state) : state), modals: [...state.modals, modal] };
  }

  if (sameModal(state.modals[index]!, modal)) {
    return state;
  }

  return { ...state, modals: state.modals.with(index, modal) };
}

function closeModal(state: LegoUi, kind: LegoModalName): LegoUi {
  return state.modals.some((modal) => modal.kind === kind)
    ? { ...state, modals: state.modals.filter((modal) => modal.kind !== kind) }
    : state;
}

function sameModal(a: LegoModal, b: LegoModal) {
  const fields: Record<string, unknown> = a;
  return Object.entries(b).every(([key, value]) => fields[key] === value);
}

/** Whether two popups hold the same payload, opener and client rectangle, by value. */
function samePopup(a: LegoPopup | undefined, b: LegoPopup) {
  return (
    a !== undefined &&
    (a === b ||
      (samePayload(a.popup, b.popup) &&
        a.opener === b.opener &&
        a.rect.left === b.rect.left &&
        a.rect.top === b.rect.top &&
        a.rect.width === b.rect.width &&
        a.rect.height === b.rect.height))
  );
}

function samePayload(a: Popup, b: Popup) {
  const fields: Record<string, unknown> = a;
  const others = Object.entries(b);
  return others.length === Object.keys(a).length && others.every(([key, value]) => fields[key] === value);
}

function withoutPopup(state: LegoUi): LegoUi {
  return state.popup === undefined ? state : { ...state, popup: undefined };
}

function withoutPanel(state: LegoUi): LegoUi {
  return state.openPanel === undefined ? state : { ...state, openPanel: undefined };
}

function withoutPenMenu(state: LegoUi): LegoUi {
  return state.penMenu === undefined ? state : { ...state, penMenu: undefined };
}

/** Edit transitions close the popup, the swatch panel and Menu, and the pen menu unless Zen mode shows it. */
function setLayout(state: LegoUi, layout: LegoUi['layout']): LegoUi {
  const cleared = closeModal(withoutBrushPanel(withoutPanel(withoutPopup(state))), 'catalog');
  if (cleared.layout === layout) {
    return cleared;
  }

  return { ...cleared, layout, penMenu: layout === 'editing' && state.zen ? { x: 0, y: 0 } : undefined };
}

function withoutBrushPanel(state: LegoUi): LegoUi {
  return state.brushPanel === undefined ? state : { ...state, brushPanel: undefined };
}

function closeTopmost(state: LegoUi): LegoUi {
  const top = state.modals.at(-1);
  if (top) {
    return closeModal(state, top.kind);
  }

  if (state.popup) {
    return withoutPopup(state);
  }

  if (state.openPanel !== undefined) {
    return withoutPanel(state);
  }

  if (state.brushPanel) {
    return withoutBrushPanel(state);
  }

  if (state.penMenu) {
    return withoutPenMenu(state);
  }

  if (state.layout === 'editing') {
    return setLayout(state, 'live');
  }

  return state;
}

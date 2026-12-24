import type { Popup } from './parts/definition';
import type { CatalogTarget } from './PartsTray';

/**
 * The LEGO studio's UI state after `event`: which layout mode the board is in, which modal dialogs are open in
 * browser top-layer order, the open swatch panel and popup, and whether the ABR viewer's lazy content stays mounted.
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
 * - A workspace switch closes the popup and the swatch panel, keeping edit mode and Parts & Options.
 * - Entering or leaving edit mode closes the popup, the swatch panel and Parts & Options.
 * - `closeTopmost` (Escape and Back) closes the topmost modal, else the popup, else the swatch panel, else edit mode.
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
      return withoutPanel(withoutPopup(state));

    case 'showPopup':
      return samePopup(state.popup, event.popup) ? state : { ...state, popup: event.popup };

    case 'keepPopup':
      return state.popup && !state.popup.kept ? { ...state, popup: { ...state.popup, kept: true } } : state;

    case 'closePopup':
      return withoutPopup(state);

    case 'setOpenPanel':
      if (state.openPanel === event.owner) {
        return state;
      }

      return { ...(event.owner !== undefined && state.popup?.kept ? withoutPopup(state) : state), openPanel: event.owner };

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
  /** The popup over the board and the rectangle of the part it opened from. */
  popup: LegoPopup | undefined;
  /** Whether the ABR viewer's lazy content is mounted, open or kept closed after its first open. */
  abrMounted: boolean;
};

/** A modal dialog with what it opened on. */
export type LegoModal =
  /** Parts & Options on `target`'s section. */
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
  /** Stays open while the user draws or uses the board, as a companion of the drawing. */
  kept?: boolean;
};

/** What can happen to the LEGO studio's UI; see `reduceLegoUi`. */
export type LegoUiEvent =
  | { type: 'openCatalog'; target: CatalogTarget }
  /** Parts & Options on its Interface section, as the Options part and File → Options open it. */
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
  | { type: 'setOpenPanel'; owner: string | undefined }
  /** Escape or Back: closes the topmost thing open, or nothing. */
  | { type: 'closeTopmost' };

/** The UI as the studio opens: live, nothing open. */
export const initialLegoUi: LegoUi = {
  layout: 'live',
  modals: [],
  openPanel: undefined,
  popup: undefined,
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
    return { ...state, modals: [...state.modals, modal] };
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

/** Edit transitions close the popup, the swatch panel and Parts & Options. */
function setLayout(state: LegoUi, layout: LegoUi['layout']): LegoUi {
  const cleared = closeModal(withoutPanel(withoutPopup(state)), 'catalog');
  return cleared.layout === layout ? cleared : { ...cleared, layout };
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

  if (state.layout === 'editing') {
    return setLayout(state, 'live');
  }

  return state;
}

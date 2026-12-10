import { createTransactionalStore } from '@app-game/paint/shared/createTransactionalStore';
import { createSignal } from 'solid-js';
import { clampDockWidth, defaultLayout, readLayout, type PanelId, type WorkspaceLayout } from './layout';

/**
 * The Desktop variant's workspace: the remembered layout (dock width and side, panel heights and collapsed panels;
 * see `WorkspaceLayout`), saved to `localStorage` after every change, and whether the panels are shown, which Tab
 * toggles for the session only, as in Photoshop. Storage failures keep the layout for this page.
 */
export function createWorkspace() {
  // Commands build on the last written layout, so several changes in one event compose.
  const store = createTransactionalStore<{ layout: WorkspaceLayout }>({ layout: read() }, { shallow: true });
  /** The layout: as last written in commands, as published in tracking scopes. */
  const layout = () => store.read((s) => s.layout);
  const [panelsShown, setPanelsShown] = createSignal(true);
  const save = (next: WorkspaceLayout) => {
    store.transact((draft) => {
      draft.layout = next;
    });
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Keep the layout for this page.
    }
  };

  return {
    layout,
    /** Sets the dock's width, limited by `clampDockWidth`. */
    setWidth(width: number) {
      save({ ...layout(), width: clampDockWidth(width) });
    },
    setDock(dock: WorkspaceLayout['dock']) {
      save({ ...layout(), dock });
    },
    /** Sets the heights of some panels, in CSS pixels. */
    setSizes(sizes: Partial<Record<PanelId, number>>) {
      save({ ...layout(), sizes: { ...layout().sizes, ...sizes } });
    },
    toggleCollapsed(id: PanelId) {
      save({ ...layout(), collapsed: { ...layout().collapsed, [id]: !layout().collapsed[id] } });
    },
    /** Expands panel `id` and shows the panels, for commands that need it in view. */
    reveal(id: PanelId) {
      setPanelsShown(true);
      if (layout().collapsed[id]) {
        save({ ...layout(), collapsed: { ...layout().collapsed, [id]: false } });
      }
    },
    /** Returns to the first start's layout, keeping the dock's side. */
    reset() {
      save({ ...defaultLayout(), dock: layout().dock });
      setPanelsShown(true);
    },
    /** The tool column, options bar and dock are shown. */
    panelsShown,
    togglePanels() {
      setPanelsShown(!panelsShown());
    }
  };
}

/** The workspace; see `createWorkspace`. */
export type Workspace = ReturnType<typeof createWorkspace>;

function read() {
  try {
    return readLayout(localStorage.getItem(storageKey));
  } catch {
    return defaultLayout();
  }
}

const storageKey = 'paint.desktop.layout';

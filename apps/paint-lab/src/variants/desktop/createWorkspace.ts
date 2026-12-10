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
  /** Replaces the layout with `change` of the last written one and saves it; returning the same layout changes nothing. */
  const update = (change: (current: WorkspaceLayout) => WorkspaceLayout) => {
    store.transact((draft) => {
      const next = change(draft.layout);
      if (next === draft.layout) {
        return;
      }

      draft.layout = next;
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // Keep the layout for this page.
      }
    });
  };

  return {
    layout,
    /** Sets the dock's width, limited by `clampDockWidth`. */
    setWidth(width: number) {
      update((current) => ({ ...current, width: clampDockWidth(width) }));
    },
    setDock(dock: WorkspaceLayout['dock']) {
      update((current) => ({ ...current, dock }));
    },
    /** Sets the heights of some panels, in CSS pixels. */
    setSizes(sizes: Partial<Record<PanelId, number>>) {
      update((current) => ({ ...current, sizes: { ...current.sizes, ...sizes } }));
    },
    toggleCollapsed(id: PanelId) {
      update((current) => ({ ...current, collapsed: { ...current.collapsed, [id]: !current.collapsed[id] } }));
    },
    /** Expands panel `id` and shows the panels, for commands that need it in view. */
    reveal(id: PanelId) {
      setPanelsShown(true);
      update((current) =>
        current.collapsed[id] ? { ...current, collapsed: { ...current.collapsed, [id]: false } } : current
      );
    },
    /** Returns to the first start's layout, keeping the dock's side. */
    reset() {
      update((current) => ({ ...defaultLayout(), dock: current.dock }));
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

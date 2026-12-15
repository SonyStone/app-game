import { createDragSensor, createSelection, type SelectionMode } from 'solid-dnd';
import { createSignal, type Accessor } from 'solid-js';

/** File-grid selection and folder drops. Selection and the drag cohort are decided on pointerdown. */
export function createFileSelection(options: {
  /** Ordered file ids; the demo keeps three columns at every size. */
  items: Accessor<readonly string[]>;
  /** Folder geometry in viewport coordinates. */
  folder: () => HTMLElement | undefined;
  /** Moves the captured cohort when released inside the folder. */
  onMove: (keys: readonly string[]) => void;
}) {
  const selection = createSelection({ items: options.items, gridColumns: 3 });
  const [mode, setMode] = createSignal<SelectionMode>('set');
  const [dragged, setDragged] = createSignal<readonly string[]>([]);
  let cohort: readonly string[] = [];
  const insideFolder = (point: { x: number; y: number }) => {
    const rect = options.folder()?.getBoundingClientRect();
    return !!rect && point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
  };
  const sensor = createDragSensor({
    threshold: 5,
    onDragStart: () => setDragged(cohort),
    onDragEnd: ({ position }) => {
      if (insideFolder(position) && cohort.length) {
        options.onMove(cohort);
        selection.clear();
      }
      setDragged([]);
    },
    onDragCancel: () => setDragged([])
  });

  /** Explicit modes stand in for modifiers on touch and pen; physical modifiers take priority. */
  function select(key: string, event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) {
    const modifiers = {
      ctrlKey: event.ctrlKey || (!event.shiftKey && mode() === 'toggle'),
      metaKey: event.metaKey,
      shiftKey: event.shiftKey || (!event.ctrlKey && !event.metaKey && mode() === 'range')
    };
    selection.handleClick(key, modifiers);
  }

  function onPointerDown(key: string, event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0 || sensor.activePointerId() !== null) {
      return;
    }
    // Snapshot before a plain press replaces selection, so dragging a member still moves the whole group.
    cohort = selection.isSelected(key) ? [...selection.selected()] : [key];
    select(key, event);
    sensor.onPointerDown(event);
  }

  return {
    selection,
    mode,
    setMode,
    select,
    onPointerDown,
    sensor,
    dragged,
    overFolder: () => sensor.isDragging() && !!sensor.position() && insideFolder(sensor.position()!),
    moveSelected: () => {
      const keys = selection.selected();
      if (keys.length) {
        options.onMove(keys);
        selection.clear();
      }
    }
  };
}

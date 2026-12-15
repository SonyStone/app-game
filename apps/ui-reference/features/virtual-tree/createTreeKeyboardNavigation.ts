/** Visible preorder row. IDs must be unique and stable across source refreshes. */
export type TreeRow = Readonly<{
  id: string;
  depth: number;
  childCount: number;
  isExpanded: boolean;
}>;

/**
 * Browser Atlas navigation, without its app commands. Home/End stay in the current
 * sibling group. The caller must scroll first, then focus after virtual rows mount.
 */
export function createTreeKeyboardNavigation<T extends TreeRow>(options: {
  /** All expanded rows, including those outside the viewport, in preorder. */
  items: () => readonly T[];
  /** Changes branch expansion; leaves have no expansion action. */
  setExpanded: (item: T, expanded: boolean) => void;
  /** Scroll destination into view before attempting DOM focus. */
  scrollTo: (item: T) => void;
  /** Schedule DOM focus after the virtualiser has rendered the destination. */
  focus: (item: T) => void;
  /** Replace selection or extend from the existing anchor. */
  select: (item: T, range: boolean) => void;
}) {
  return { handleKeyDown };

  function handleKeyDown(event: KeyboardEvent, item: T): void {
    if (event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const items = options.items();
    const index = items.findIndex((candidate) => candidate.id === item.id);
    if (index < 0) {
      return;
    }
    let destination: T | undefined;
    switch (event.key) {
      case 'ArrowDown':
        destination = items[index + 1];
        break;
      case 'ArrowUp':
        destination = items[index - 1];
        break;
      case 'Home':
      case 'End': {
        destination = item;
        const direction = event.key === 'Home' ? -1 : 1;
        for (let i = index + direction; i >= 0 && i < items.length; i += direction) {
          const candidate = items[i]!;
          if (candidate.depth < item.depth) {
            break;
          }
          if (candidate.depth === item.depth) {
            destination = candidate;
          }
        }
        break;
      }
      case 'ArrowRight':
        if (item.childCount > 0) {
          if (!item.isExpanded) {
            options.setExpanded(item, true);
          } else {
            destination = items[index + 1];
          }
        }
        break;
      case 'ArrowLeft':
        if (item.childCount > 0 && item.isExpanded) {
          options.setExpanded(item, false);
        } else {
          destination = items
            .slice(0, index)
            .reverse()
            .find((row) => row.depth < item.depth);
        }
        break;
      case 'Enter':
        if (item.childCount > 0) {
          options.setExpanded(item, !item.isExpanded);
        }
        break;
      case ' ':
        destination = item;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (destination) {
      options.scrollTo(destination);
      options.select(destination, event.shiftKey);
      options.focus(destination);
    }
  }
}

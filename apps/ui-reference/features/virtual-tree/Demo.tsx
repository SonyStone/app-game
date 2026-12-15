import { createDynamicHeight, createVirtualNestedList, type VirtualNestedItem } from '@app-game/solid-virtual';
import { For, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import { WireLabel } from '../../src/wire/Wire';
import { createTreeKeyboardNavigation, type TreeRow } from './createTreeKeyboardNavigation';
import { createTreeSelection, treeSelectionModifiers } from './createTreeSelection';
import styles from './Demo.module.css';

/** Thousands of stable objects; only the viewport and 48 px overscan get DOM rows. */
export default function Demo() {
  const roots = makeTree();
  const [scroller, setScroller] = createSignal<HTMLDivElement>();
  const [expanded, setExpanded] = createSignal(
    new Set(roots.filter((item) => item.id !== 'folder-1').map((item) => item.id))
  );
  const [focused, setFocused] = createSignal('folder-0');
  const isExpanded = (item: Item) => expanded().has(item.id);
  const toggle = (item: Item, value = !isExpanded(item)) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (value) {
        next.add(item.id);
      } else {
        next.delete(item.id);
      }
      return next;
    });
  };
  const visible = createMemo(() => {
    const rows: Row[] = [];
    const visit = (items: readonly Item[], depth: number) => {
      items.forEach((item, index) => {
        rows.push({
          ...item,
          item,
          depth,
          childCount: item.children.length,
          isExpanded: isExpanded(item),
          index,
          siblings: items.length
        });
        if (isExpanded(item)) {
          visit(item.children, depth + 1);
        }
      });
    };
    visit(roots, 0);
    return rows;
  });
  const selection = createTreeSelection({ tree: { visibleItems: visible } });
  const list = createVirtualNestedList({
    items: roots,
    elementRef: scroller,
    itemHeight: createDynamicHeight<Item>({ estimate: (item) => (item.note ? 46 : 30) }),
    getChildren: (item) => item.children,
    isExpanded,
    overscan: 48
  });
  const rendered = createMemo(() => {
    const rows: VirtualNestedItem<Item>[] = [];
    const visit = (items: readonly VirtualNestedItem<Item>[]) => {
      for (const row of items) {
        if (
          row.top + row.ownHeight > list.scrollPosition - 48 &&
          row.top < list.scrollPosition + list.viewportHeight + 48
        ) {
          rows.push(row);
        }
        visit(row.children());
      }
    };
    visit(list.children());
    return rows;
  });
  let focusFrame = 0;
  onCleanup(() => cancelAnimationFrame(focusFrame));
  const navigation = createTreeKeyboardNavigation<Row>({
    items: visible,
    setExpanded: (row, value) => toggle(row.item, value),
    scrollTo: (row) => {
      list.scrollTo(row.item);
    },
    select: (row, range) => (range ? selection.selectRange(row) : selection.selectOnly(row)),
    focus: (row) => {
      setFocused(row.id);
      cancelAnimationFrame(focusFrame);
      focusFrame = requestAnimationFrame(() => {
        scroller()?.querySelector<HTMLElement>(`[data-id="${row.id}"]`)?.focus({ preventScroll: true });
      });
    }
  });
  return (
    <div class={styles.root}>
      <header data-hint data-part="counter">
        <strong>{rendered().length} rendered</strong>
        <span> / 3,240 rows</span>
      </header>
      <div data-hint class={styles.hint}>
        Scroll · tap ▸ · arrows · Shift selects
      </div>
      <div
        ref={setScroller}
        class={styles.viewport}
        role="tree"
        aria-label="Project files"
        aria-multiselectable="true"
        data-part="viewport"
        tabindex={rendered().some((row) => row.item.id === focused()) ? -1 : 0}
        onKeyDown={(event) => {
          if (event.target === event.currentTarget) {
            const row = visible().find((item) => item.id === focused()) ?? visible()[0];
            if (row) {
              navigation.handleKeyDown(event, row);
            }
          }
        }}
      >
        <div class={styles.space} style={{ height: `${list.totalHeight}px` }}>
          <For each={rendered()}>
            {(virtual) => {
              const initialRow = untrack(() => visible().find((entry) => entry.id === virtual.item.id))!;
              const row = () => visible().find((entry) => entry.id === virtual.item.id) ?? initialRow;
              return (
                <div
                  ref={virtual.setElementRef}
                  class={styles.row}
                  role="treeitem"
                  aria-label={virtual.item.label}
                  data-part="row"
                  data-id={virtual.item.id}
                  aria-level={virtual.depth + 1}
                  aria-posinset={row().index + 1}
                  aria-setsize={row().siblings}
                  aria-expanded={virtual.childCount ? (isExpanded(virtual.item) ? 'true' : 'false') : undefined}
                  aria-selected={selection.isSelected(row()) ? 'true' : 'false'}
                  tabindex={focused() === virtual.item.id ? 0 : -1}
                  style={{
                    top: `${virtual.top}px`,
                    height: virtual.item.note ? '46px' : '30px',
                    'padding-left': `${virtual.depth * 16 + 4}px`
                  }}
                  onFocus={() => setFocused(virtual.item.id)}
                  onClick={(event) => {
                    selection.click(row(), treeSelectionModifiers(event));
                    event.currentTarget.focus();
                  }}
                  onKeyDown={(event) => navigation.handleKeyDown(event, row())}
                >
                  <span
                    class={styles.chevron}
                    data-part="disclosure"
                    aria-hidden="true"
                    onClick={(event) => {
                      if (virtual.childCount) {
                        event.stopPropagation();
                        toggle(virtual.item);
                      }
                    }}
                  >
                    {virtual.childCount ? (isExpanded(virtual.item) ? '▾' : '▸') : '·'}
                  </span>
                  <span class={styles.label}>
                    <WireLabel width={`${4 + (row().index % 4)}em`} />
                    {virtual.item.note && (
                      <small>
                        <WireLabel width="2em" />
                      </small>
                    )}
                  </span>
                </div>
              );
            }}
          </For>
        </div>
      </div>
      <footer data-hint>
        {selection.selectedItems().length} selected · {visible().length} expanded rows
      </footer>
    </div>
  );
}

type Item = { id: string; label: string; note?: string; children: Item[] };
type Row = Item & TreeRow & { item: Item; index: number; siblings: number };

function makeTree(): Item[] {
  return Array.from({ length: 240 }, (_, index) => ({
    id: `folder-${index}`,
    label: `Module ${String(index + 1).padStart(3, '0')}`,
    children: Array.from({ length: index < 120 ? 13 : 12 }, (_, child) => ({
      id: `file-${index}-${child}`,
      label: `file-${child + 1}.ts`,
      note: child % 4 === 0 ? 'Modified · working copy' : undefined,
      children: []
    }))
  }));
}

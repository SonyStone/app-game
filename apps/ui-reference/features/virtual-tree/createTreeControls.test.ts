import { createRoot, flush } from 'solid-js';
import { describe, expect, it } from 'vitest';
import { createTreeKeyboardNavigation, type TreeRow } from './createTreeKeyboardNavigation';
import { createTreeSelection } from './createTreeSelection';

const rows: TreeRow[] = [
  { id: 'a', depth: 0, childCount: 3, isExpanded: true },
  { id: 'a1', depth: 1, childCount: 1, isExpanded: true },
  { id: 'a11', depth: 2, childCount: 0, isExpanded: false },
  { id: 'a2', depth: 1, childCount: 0, isExpanded: false },
  { id: 'a3', depth: 1, childCount: 0, isExpanded: false },
  { id: 'b', depth: 0, childCount: 1, isExpanded: false }
];

describe('stable-ID selection', () => {
  it('retains the range anchor, normalises roots and survives object refresh', () => {
    let visible = rows;
    const { selection, dispose } = createRoot((dispose) => ({
      selection: createTreeSelection({ tree: { visibleItems: () => visible } }),
      dispose
    }));
    selection.selectOnly(rows[1]!);
    selection.selectRange(rows[4]!);
    expect(selection.selectedItems().map((row) => row.id)).toEqual(['a1', 'a11', 'a2', 'a3']);
    expect(selection.selectedRoots().map((row) => row.id)).toEqual(['a1', 'a2', 'a3']);
    selection.selectRange(rows[2]!);
    expect(selection.selectedItems().map((row) => row.id)).toEqual(['a1', 'a11']);
    visible = rows.map((row) => ({ ...row }));
    expect(selection.isSelected(visible[1]!)).toBe(true);
    expect(selection.selectedItems()[0]).toBe(visible[1]);
    selection.click(visible[5]!, { toggle: true, range: true });
    expect(selection.selectedItems()).toHaveLength(5);
    visible = [rows[0]!, rows[5]!];
    selection.toggle(rows[0]!);
    expect(selection.selectedItems().map((row) => row.id)).toEqual(['a', 'b']);
    visible = rows;
    expect(selection.selectedItems().map((row) => row.id)).toEqual(['a', 'b']);
    selection.clear();
    flush();
    expect(selection.selectedRoots()).toEqual([]);
    dispose();
  });
});

describe('logical keyboard navigation', () => {
  function setup(items = rows) {
    const calls: string[] = [];
    const navigation = createTreeKeyboardNavigation({
      items: () => items,
      setExpanded: (row, expanded) => calls.push(`expand:${row.id}:${expanded}`),
      scrollTo: (row) => calls.push(`scroll:${row.id}`),
      select: (row, range) => calls.push(`select:${row.id}:${range}`),
      focus: (row) => calls.push(`focus:${row.id}`)
    });
    return {
      calls,
      key: (key: string, row: TreeRow, shiftKey = false) =>
        navigation.handleKeyDown(new KeyboardEvent('keydown', { key, shiftKey, cancelable: true }), row)
    };
  }
  it('skips descendants for sibling Home/End and scrolls before focus', () => {
    const { calls, key } = setup();
    key('End', rows[1]!, true);
    expect(calls).toEqual(['scroll:a3', 'select:a3:true', 'focus:a3']);
    calls.length = 0;
    key('Home', rows[4]!);
    expect(calls).toEqual(['scroll:a1', 'select:a1:false', 'focus:a1']);
  });
  it('expands, enters children, collapses and finds parents', () => {
    const { calls, key } = setup();
    key('ArrowRight', rows[5]!);
    key('ArrowRight', rows[0]!);
    key('ArrowLeft', rows[1]!);
    key('ArrowLeft', rows[2]!);
    expect(calls).toEqual([
      'expand:b:true',
      'scroll:a1',
      'select:a1:false',
      'focus:a1',
      'expand:a1:false',
      'scroll:a1',
      'select:a1:false',
      'focus:a1'
    ]);
  });
  it('walks expanded preorder, handles boundaries and ignores unknown IDs', () => {
    const { calls, key } = setup();
    key('ArrowDown', rows[1]!);
    key('ArrowUp', rows[0]!);
    key('ArrowDown', rows[5]!);
    key('ArrowDown', { ...rows[0]!, id: 'removed' });
    expect(calls).toEqual(['scroll:a11', 'select:a11:false', 'focus:a11']);
  });
});

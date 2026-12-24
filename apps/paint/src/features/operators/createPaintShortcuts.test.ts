// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createOperatorDispatcher, createOperatorRegistry, type OperatorDispatchEvent } from './createOperatorRegistry';
import { defineOperator } from './defineOperator';
import { paintToolSchema } from './paintOperators';
import { createPaintShortcuts } from './createPaintShortcuts';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
});

function mount(
  panelOpen: () => boolean,
  options: { selectionActive?: () => boolean; canUndo?: () => boolean; canResetZoom?: () => boolean } = {}
) {
  const selectionActive = options.selectionActive ?? (() => true);
  const canUndo = options.canUndo ?? (() => true);
  const canResetZoom = options.canResetZoom ?? (() => true);
  const actions = {
    closePanel: vi.fn(panelOpen),
    chooseTool: vi.fn(),
    selectionAction: vi.fn(),
    duplicate: vi.fn(),
    deselect: vi.fn(),
    selectAll: vi.fn(),
    invertSelection: vi.fn(),
    chooseWand: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    save: vi.fn(),
    swapColors: vi.fn(),
    resetColors: vi.fn(),
    scaleBrush: vi.fn(),
    zoomBy: vi.fn(),
    resetZoom: vi.fn(),
    transform: vi.fn(),
    confirm: vi.fn(() => true),
    cancel: vi.fn()
  };
  const events: OperatorDispatchEvent[] = [];
  const registry = createOperatorRegistry([
    defineOperator({
      id: 'tool.choose',
      label: 'Choose tool',
      params: z.object({ tool: paintToolSchema }),
      run: (_ctx, { tool }) => actions.chooseTool(tool)
    }),
    defineOperator({ id: 'tool.chooseWand', label: 'Magic wand', run: () => actions.chooseWand() }),
    defineOperator({
      id: 'selection.copy',
      label: 'Copy',
      when: selectionActive,
      run: () => actions.selectionAction('copy')
    }),
    defineOperator({
      id: 'selection.cut',
      label: 'Cut',
      when: selectionActive,
      run: () => actions.selectionAction('cut')
    }),
    defineOperator({
      id: 'selection.paste',
      label: 'Paste',
      when: selectionActive,
      run: () => actions.selectionAction('paste')
    }),
    defineOperator({
      id: 'selection.copyToLayer',
      label: 'Copy to new layer',
      when: selectionActive,
      run: () => actions.selectionAction('copy-layer')
    }),
    defineOperator({
      id: 'selection.moveToLayer',
      label: 'Move to new layer',
      when: selectionActive,
      run: () => actions.selectionAction('new-layer')
    }),
    defineOperator({ id: 'layer.duplicate', label: 'Duplicate', run: () => actions.duplicate() }),
    defineOperator({
      id: 'selection.delete',
      label: 'Delete',
      when: selectionActive,
      run: () => actions.selectionAction('delete')
    }),
    defineOperator({ id: 'selection.deselect', label: 'Deselect', run: () => actions.deselect() }),
    defineOperator({ id: 'selection.selectAll', label: 'Select all', run: () => actions.selectAll() }),
    defineOperator({ id: 'selection.invert', label: 'Invert', run: () => actions.invertSelection() }),
    defineOperator({ id: 'history.undo', label: 'Undo', when: canUndo, run: () => actions.undo() }),
    defineOperator({ id: 'history.redo', label: 'Redo', run: () => actions.redo() }),
    defineOperator({ id: 'file.download', label: 'Save', run: () => actions.save() }),
    defineOperator({ id: 'color.swap', label: 'Swap colors', run: () => actions.swapColors() }),
    defineOperator({ id: 'color.reset', label: 'Reset colors', run: () => actions.resetColors() }),
    defineOperator({
      id: 'brush.scaleSize',
      label: 'Scale brush',
      params: z.object({ factor: z.number().positive() }),
      run: (_ctx, { factor }) => actions.scaleBrush(factor)
    }),
    defineOperator({
      id: 'camera.zoomBy',
      label: 'Zoom canvas',
      params: z.object({ factor: z.number().positive() }),
      run: (_ctx, { factor }) => actions.zoomBy(factor)
    }),
    defineOperator({ id: 'camera.resetZoom', label: 'Reset zoom', when: canResetZoom, run: () => actions.resetZoom() }),
    defineOperator({ id: 'transform.toggle', label: 'Transform', run: () => actions.transform() }),
    defineOperator({ id: 'session.confirm', label: 'Confirm', run: () => actions.confirm() }),
    defineOperator({ id: 'session.cancel', label: 'Cancel', run: () => actions.cancel() })
  ]);
  const operators = createOperatorDispatcher(undefined, registry);
  createRoot((disposeRoot) => {
    dispose = disposeRoot;
    operators.observe((event) => events.push(event));
    createPaintShortcuts({ closePanel: actions.closePanel, operators });
  });
  return { actions, events };
}

const press = (key: string, init: KeyboardEventInit = {}) =>
  window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));

it('closes an open panel with Escape without cancelling the lasso outline', () => {
  let open = true;
  const { actions } = mount(() => {
    const wasOpen = open;
    open = false;
    return wasOpen;
  });

  press('Escape');
  expect(actions.closePanel).toHaveBeenCalledTimes(1);
  expect(actions.cancel).not.toHaveBeenCalled();

  press('Escape');
  expect(actions.cancel).toHaveBeenCalledTimes(1);
});

it('starts or applies a transform with Ctrl/Cmd+T and confirms with Enter', () => {
  const { actions } = mount(() => false);
  const transform = press('t', { metaKey: true });
  press('t', { ctrlKey: true });
  expect(transform).toBe(false);
  expect(actions.transform).toHaveBeenCalledTimes(2);
  press('Enter');
  expect(actions.confirm).toHaveBeenCalledOnce();

  const button = document.body.appendChild(document.createElement('button'));
  button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  expect(actions.confirm).toHaveBeenCalledOnce();
  button.remove();
});

it('ignores single-key tool and size shortcuts held with modifiers', () => {
  const { actions } = mount(() => false);

  press('b', { altKey: true });
  press('l', { ctrlKey: true });
  press('[', { metaKey: true });
  press(']', { altKey: true });
  expect(actions.chooseTool).not.toHaveBeenCalled();
  expect(actions.scaleBrush).not.toHaveBeenCalled();

  press('b');
  press(']');
  expect(actions.chooseTool).toHaveBeenCalledWith('brush');
  expect(actions.scaleBrush).toHaveBeenCalledWith(1.25);
});

it('matches letters and brackets by physical key on non-Latin layouts, and by the typed letter on Latin ones', () => {
  const { actions } = mount(() => false);

  press('и', { code: 'KeyB' });
  press('х', { code: 'BracketLeft' });
  press('я', { code: 'KeyZ', ctrlKey: true });
  expect(actions.chooseTool).toHaveBeenCalledWith('brush');
  expect(actions.scaleBrush).toHaveBeenCalledWith(0.8);
  expect(actions.undo).toHaveBeenCalledOnce();

  // Dvorak types `e` on the physical D key.
  press('e', { code: 'KeyD' });
  expect(actions.chooseTool).toHaveBeenLastCalledWith('eraser');
  expect(actions.resetColors).not.toHaveBeenCalled();
});

it('zooms the canvas instead of the page and redoes with Ctrl+Y', () => {
  const { actions } = mount(() => false);
  const zoomIn = new KeyboardEvent('keydown', { key: '=', ctrlKey: true, cancelable: true });
  window.dispatchEvent(zoomIn);
  press('-', { metaKey: true });
  press('0', { ctrlKey: true });
  press('y', { ctrlKey: true });
  expect(zoomIn.defaultPrevented).toBe(true);
  expect(actions.zoomBy.mock.calls).toEqual([[1.25], [0.8]]);
  expect(actions.resetZoom).toHaveBeenCalledOnce();
  expect(actions.redo).toHaveBeenCalledOnce();

  press('0');
  expect(actions.resetZoom).toHaveBeenCalledOnce();
});

it('selects all, inverts the selection and chooses the magic wand', () => {
  const { actions } = mount(() => false);
  press('a', { ctrlKey: true });
  press('I', { metaKey: true, shiftKey: true });
  press('w');
  press('a');
  expect(actions.selectAll).toHaveBeenCalledOnce();
  expect(actions.invertSelection).toHaveBeenCalledOnce();
  expect(actions.chooseWand).toHaveBeenCalledOnce();
});

it('preserves preventDefault parity for selection shortcuts and disabled undo/resetZoom', () => {
  const [selectionActive, setSelectionActive] = createSignal(false);
  const { actions, events } = mount(() => false, {
    selectionActive,
    canUndo: () => false,
    canResetZoom: () => false
  });

  // Without a selection tool, Ctrl+C/X/V and Delete must NOT preventDefault so browser copy/paste/edit keep working.
  for (const key of ['c', 'x', 'v']) {
    expect(press(key, { ctrlKey: true })).toBe(true);
  }

  for (const key of ['Delete', 'Backspace']) {
    expect(press(key)).toBe(true);
  }

  expect(actions.selectionAction).not.toHaveBeenCalled();

  // With a selection tool active, Ctrl+C and Delete preventDefault and dispatch with source `'shortcut'`.
  setSelectionActive(true);
  flush();
  const copySelection = new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, cancelable: true });
  window.dispatchEvent(copySelection);
  expect(copySelection.defaultPrevented).toBe(true);
  expect(actions.selectionAction).toHaveBeenCalledWith('copy');

  const deleteSelection = new KeyboardEvent('keydown', { key: 'Delete', cancelable: true });
  window.dispatchEvent(deleteSelection);
  expect(deleteSelection.defaultPrevented).toBe(true);
  expect(actions.selectionAction).toHaveBeenLastCalledWith('delete');

  // Ctrl+Z and Ctrl+0 always preventDefault even when their operators are disabled.
  const undo = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, cancelable: true });
  window.dispatchEvent(undo);
  expect(undo.defaultPrevented).toBe(true);
  expect(actions.undo).not.toHaveBeenCalled();

  const resetZoom = new KeyboardEvent('keydown', { key: '0', ctrlKey: true, cancelable: true });
  window.dispatchEvent(resetZoom);
  expect(resetZoom.defaultPrevented).toBe(true);
  expect(actions.resetZoom).not.toHaveBeenCalled();

  expect(events.map(({ id, source, outcome }) => [id, source, outcome.status === 'refused' ? outcome.code : outcome.status])).toEqual([
    ['selection.copy', 'shortcut', 'committed'],
    ['selection.delete', 'shortcut', 'committed'],
    ['history.undo', 'shortcut', 'disabled'],
    ['camera.resetZoom', 'shortcut', 'disabled']
  ]);

  for (const key of ['y', 's', 'd', 'a', 't', '=', '-']) {
    expect(press(key, { ctrlKey: true })).toBe(false);
  }
});

it('puts the selection on a new layer with J, or the whole layer without one', () => {
  const [selected, setSelected] = createSignal(true);
  const { actions } = mount(() => false, { selectionActive: selected });
  press('j', { metaKey: true });
  press('j', { metaKey: true, shiftKey: true });
  expect(actions.selectionAction.mock.calls).toEqual([['copy-layer'], ['new-layer']]);
  expect(actions.duplicate).not.toHaveBeenCalled();

  setSelected(false);
  flush();
  press('j', { metaKey: true });
  expect(actions.selectionAction).toHaveBeenCalledTimes(2);
  expect(actions.duplicate).toHaveBeenCalledOnce();
});

it('checks local modal admission and settles a controller that reports no change', () => {
  const run = vi.fn(() => false);
  let transforming = true;
  const registry = createOperatorRegistry([
    defineOperator({ id: 'test.localEdit', label: 'Local edit', modal: 'edit', run })
  ]);
  const dispatcher = createOperatorDispatcher(undefined, registry, {
    activeModals: () => new Set(transforming ? ['transform'] : [])
  });

  expect(dispatcher.dispatch('test.localEdit')).toMatchObject({ status: 'refused', code: 'modal' });
  expect(run).not.toHaveBeenCalled();

  transforming = false;
  expect(dispatcher.dispatch('test.localEdit')).toMatchObject({ status: 'noop' });
  expect(run).toHaveBeenCalledOnce();
});

it('ignores shortcuts inside editable fields, open dialogs, and IME composition', () => {
  const { actions } = mount(() => false);
  const input = document.body.appendChild(document.createElement('input'));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true, cancelable: true }));
  input.remove();

  const dialog = document.body.appendChild(document.createElement('dialog'));
  dialog.setAttribute('open', '');
  dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  dialog.remove();

  press('b', { isComposing: true });
  press('z', { ctrlKey: true, isComposing: true });

  expect(actions.chooseTool).not.toHaveBeenCalled();
  expect(actions.cancel).not.toHaveBeenCalled();
  expect(actions.undo).not.toHaveBeenCalled();
});

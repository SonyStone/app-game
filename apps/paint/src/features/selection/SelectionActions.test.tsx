// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { SelectionActions } from './SelectionActions';

const disposers: (() => void)[] = [];

afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  flush();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it('exposes Delete directly on the active selection bar and omits it from the Edit flyout', () => {
  const onAction = vi.fn();
  const [selected, setSelected] = createSignal(true);
  const [busy, setBusy] = createSignal(false);

  mount(() => (
    <SelectionActions
      outline={[
        { x: 100, y: 100 },
        { x: 200, y: 100 },
        { x: 200, y: 200 },
        { x: 100, y: 200 }
      ]}
      selected={selected()}
      size={{ width: 800, height: 600 }}
      disabled={false}
      busy={busy()}
      hasClipboard={false}
      onAction={onAction}
      onTransform={vi.fn()}
      onDeselect={vi.fn()}
      onSelectAll={vi.fn()}
      onInvert={vi.fn()}
      onFeather={vi.fn()}
      selectionTool="lasso"
      onSelectionTool={vi.fn()}
      mode="replace"
      onMode={vi.fn()}
      wand={{ tolerance: 32, contiguous: true, source: 'layer', antialias: true }}
      onWand={vi.fn()}
      tool="lasso"
      onTool={vi.fn()}
      onFillSelection={vi.fn()}
    />
  ));

  const bar = document.querySelector<HTMLElement>('[role="toolbar"][aria-label="Selection actions"]')!;
  const deleteButton = bar.querySelector<HTMLButtonElement>('button[aria-label="Delete"]')!;
  expect(deleteButton).not.toBeNull();
  expect(deleteButton.title).toBe('Delete selected pixels · Del');
  expect(deleteButton.disabled).toBe(false);

  deleteButton.click();
  expect(onAction).toHaveBeenCalledTimes(1);
  expect(onAction).toHaveBeenCalledWith('delete');

  setBusy(true);
  flush();
  expect(deleteButton.disabled).toBe(true);

  setBusy(false);
  flush();
  bar.querySelector<HTMLButtonElement>('button[aria-label="Edit selected pixels"]')!.click();
  flush();
  const menuItems = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) => item.textContent);
  expect(menuItems.some((text) => text?.startsWith('Delete'))).toBe(false);

  setSelected(false);
  flush();
  expect(document.querySelector('button[aria-label="Delete"]')).toBeNull();
});

function mount(view: Parameters<typeof render>[0]) {
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(render(view, host));
  flush();
}

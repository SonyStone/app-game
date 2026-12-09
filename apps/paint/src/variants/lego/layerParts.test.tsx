// @vitest-environment jsdom
import { createDocument } from '@app-game/paint-core/document';
import { render } from '@solidjs/web';
import { createRoot, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LegoServicesContext } from './LegoServices';
import { PartFrame } from './PartFrame';
import { createTestServices } from './testServices';

const disposers: (() => void)[] = [];
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  // jsdom has no popovers: opening one only has to succeed.
  HTMLElement.prototype.showPopover ??= function () {};
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const dispose of disposers.splice(0)) {
    dispose();
  }

  flush();
  document.body.replaceChildren();
  localStorage.clear();
});

it('renames the layer the name field was focused on, through its property, once', () => {
  const { host, doc, spies, sync } = mount('layers:name', { columns: 4, rows: 1 });
  const first = doc.state().activeId;
  doc.changeLayer({ type: 'add' });
  sync();
  const field = host.querySelector('input')!;
  doc.changeLayer({ type: 'select', id: first });
  sync();
  field.dispatchEvent(new FocusEvent('focus'));
  doc.changeLayer({ type: 'add' });
  sync();
  spies.layerAction.mockClear();

  field.value = '  Sketch  ';
  field.dispatchEvent(new Event('change', { bubbles: true }));
  flush();
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({ type: 'update', id: first, patch: { name: 'Sketch' } });

  spies.layerAction.mockClear();
  field.dispatchEvent(new FocusEvent('blur'));
  flush();
  field.value = '   ';
  field.dispatchEvent(new Event('change', { bubbles: true }));
  expect(spies.layerAction).not.toHaveBeenCalled();
  expect(field.value).toBe(doc.state().nodes.find((node) => node.id === doc.state().activeId)?.name);
});

it('sets the blend mode through the active layer property', () => {
  const { host, doc, spies } = mount('layers:blend', { columns: 3, rows: 1 });
  host.querySelector<HTMLButtonElement>('[aria-label="Layer blend mode"]')!.click();
  flush();
  host.ownerDocument.querySelector<HTMLButtonElement>('[role="option"][data-item="multiply"]')!.click();
  flush();
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({
    type: 'update',
    id: doc.state().activeId,
    patch: { blend: 'multiply' }
  });
});

it('keeps a name draft with the layer it began on while the selection moves, and commits or cancels it there', () => {
  const { host, doc, spies, sync } = mount('layers:name', { columns: 4, rows: 1 });
  const first = doc.state().activeId;
  const firstName = doc.state().nodes.find((node) => node.id === first)!.name;
  doc.changeLayer({ type: 'add' });
  sync();
  const second = doc.state().activeId;
  doc.changeLayer({ type: 'select', id: first });
  sync();
  const field = host.querySelector('input')!;
  field.dispatchEvent(new FocusEvent('focus'));
  flush();
  field.value = 'Draft';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  doc.changeLayer({ type: 'select', id: second });
  sync();
  expect(field.value).toBe('Draft');
  spies.layerAction.mockClear();

  field.dispatchEvent(new Event('change', { bubbles: true }));
  flush();
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({ type: 'update', id: first, patch: { name: 'Draft' } });

  // Escape restores the name of the layer the field was focused on, not of the one selected now.
  spies.layerAction.mockClear();
  field.dispatchEvent(new FocusEvent('blur'));
  doc.changeLayer({ type: 'select', id: first });
  sync();
  field.dispatchEvent(new FocusEvent('focus'));
  flush();
  field.value = 'Abandoned';
  doc.changeLayer({ type: 'select', id: second });
  sync();
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(field.value).toBe('Draft');
  field.dispatchEvent(new Event('change', { bubbles: true }));
  expect(spies.layerAction).not.toHaveBeenCalled();
  expect(firstName).not.toBe('Draft');
});

it('sets the blend mode on the layer the picker was opened for, however the selection moves meanwhile', () => {
  const { host, doc, spies, sync } = mount('layers:blend', { columns: 3, rows: 1 });
  const first = doc.state().activeId;
  doc.changeLayer({ type: 'add' });
  sync();
  const second = doc.state().activeId;
  doc.changeLayer({ type: 'update', id: second, patch: { blend: 'screen' } });
  doc.changeLayer({ type: 'select', id: first });
  sync();
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Layer blend mode"]')!;
  trigger.click();
  flush();
  doc.changeLayer({ type: 'select', id: second });
  sync();
  // The open list still shows the layer it was opened for.
  expect(trigger.textContent).toContain('Normal');
  spies.layerAction.mockClear();

  host.ownerDocument.querySelector<HTMLButtonElement>('[role="option"][data-item="multiply"]')!.click();
  flush();
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({ type: 'update', id: first, patch: { blend: 'multiply' } });

  // Closed, the part follows the selection again.
  expect(trigger.textContent).toContain('Screen');
});

/** Mounts part `kind` against a reactive document, without engine resources. */
function mount(kind: string, span: { columns: number; rows: number }) {
  const created = createRoot((dispose) => {
    disposers.push(dispose);
    return createTestServices();
  });
  const doc = createDocument();
  const sync = () => {
    created.setLayerState(doc.state());
    flush();
  };
  created.setLayerState(doc.state());
  created.spies.layerAction.mockImplementation((action) => {
    doc.changeLayer(action);
    sync();
  });
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(
      () => (
        <LegoServicesContext value={created.services}>
          <PartFrame kind={kind} span={span} />
        </LegoServicesContext>
      ),
      host
    )
  );
  flush();
  return { host, doc, spies: created.spies, sync };
}

// @vitest-environment jsdom
import { createDocument } from '@app-game/paint-core/document';
import { render } from '@solidjs/web';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { LegoServicesContext } from './LegoServices';
import { PartFrame } from './PartFrame';
import type { PartBinding } from './parts/definition';
import { valueParts } from './parts/values';
import { createTestServices } from './testServices';

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) {
    dispose();
  }

  flush();
  document.body.replaceChildren();
  localStorage.clear();
});

it('commits typed and arrow-key opacity immediately, including after a pointer tap', () => {
  const { input, services, spies } = mountOpacity();
  pointer(input, 'pointerdown', 120);
  pointer(input, 'pointerup', 120);
  input.value = '40';
  input.dispatchEvent(new Event('change', { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  flush();
  expect(spies.layerAction).toHaveBeenLastCalledWith({
    type: 'update',
    id: services.layers.state().activeId,
    patch: { opacity: 0.4 }
  });
  expect(input.value).toBe('40');
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  flush();
  expect(input.value).toBe('39');
  expect(spies.layerAction).toHaveBeenCalledTimes(2);
  expect(spies.layerAction).toHaveBeenLastCalledWith({
    type: 'update',
    id: services.layers.state().activeId,
    patch: { opacity: 0.39 }
  });
});

it('defers scrub commands until release and ignores unchanged or cancelled gestures', () => {
  const { input, spies } = mountOpacity();
  pointer(input, 'pointerdown', 120);
  pointer(input, 'pointermove', 60);
  expect(spies.layerAction).not.toHaveBeenCalled();
  pointer(input, 'pointerup', 60);
  expect(spies.layerAction).toHaveBeenCalledTimes(1);
  expect(input.value).toBe('75');
  spies.layerAction.mockClear();
  pointer(input, 'pointerdown', 120);
  pointer(input, 'pointermove', 60);
  pointer(input, 'pointermove', 120);
  pointer(input, 'pointerup', 120);
  expect(spies.layerAction).not.toHaveBeenCalled();
  pointer(input, 'pointerdown', 120);
  pointer(input, 'pointermove', 60);
  pointer(input, 'pointercancel', 60);
  expect(input.value).toBe('75');
  expect(spies.layerAction).not.toHaveBeenCalled();
});

it('lands a scrubbed opacity on the layer the scrub began on, however the selection moves meanwhile', () => {
  const { input, doc, spies, sync } = mountOpacity();
  const [first] = doc.state().layers;
  doc.changeLayer({ type: 'add' });
  sync();
  const second = doc.state().activeId;
  spies.layerAction.mockClear();
  pointer(input, 'pointerdown', 120);
  pointer(input, 'pointermove', 60);
  doc.changeLayer({ type: 'select', id: first!.id });
  sync();
  pointer(input, 'pointerup', 60);
  expect(spies.layerAction).toHaveBeenCalledTimes(1);
  expect(spies.layerAction).toHaveBeenCalledWith({ type: 'update', id: second, patch: { opacity: 0.75 } });
});

it('sends nothing on release when the captured layer already holds the value, and ignores a folder', () => {
  const { input, doc, spies, sync } = mountOpacity();
  const id = doc.state().activeId;
  spies.layerAction.mockClear();
  pointer(input, 'pointerdown', 120);
  pointer(input, 'pointermove', 60);
  // Another input, such as the layers popover, sets the same value while the scrub is under way.
  doc.changeLayer({ type: 'update', id, patch: { opacity: 0.75 } });
  sync();
  pointer(input, 'pointerup', 60);
  expect(spies.layerAction).not.toHaveBeenCalled();

  doc.changeLayer({ type: 'add-group' });
  sync();
  expect(doc.state().nodes.find((node) => node.id === doc.state().activeId)?.kind).toBe('group');
  pointer(input, 'pointerdown', 120);
  pointer(input, 'pointermove', 60);
  pointer(input, 'pointerup', 60);
  expect(spies.layerAction).not.toHaveBeenCalled();
});

it('types an opacity for the layer the keypad was opened for, however the selection moves meanwhile', () => {
  const { host, doc, spies, sync } = mountOpacity('slider');
  const first = doc.state().activeId;
  doc.changeLayer({ type: 'add' });
  sync();
  const second = doc.state().activeId;
  doc.changeLayer({ type: 'select', id: first });
  sync();
  const chip = host.querySelector<HTMLElement>('[data-value-chip]')!;
  pointer(chip, 'pointerdown', 0);
  pointer(chip, 'pointerup', 0);
  const keypad = document.querySelector<HTMLElement>('[popover][role="dialog"]')!;
  doc.changeLayer({ type: 'select', id: second });
  sync();
  spies.layerAction.mockClear();

  for (const key of ['4', '0']) {
    keypad.querySelector<HTMLButtonElement>(`[data-key="${key}"]`)!.click();
    flush();
  }
  [...keypad.querySelectorAll('button')].find((button) => button.textContent === 'OK')!.click();
  flush();
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({ type: 'update', id: first, patch: { opacity: 0.4 } });
});

it('drops a tapped field’s layer on blur, so a keyboard edit after refocusing lands on the layer shown', () => {
  const { input, doc, spies, sync } = mountOpacity();
  const first = doc.state().activeId;
  doc.changeLayer({ type: 'add' });
  sync();
  const second = doc.state().activeId;
  doc.changeLayer({ type: 'update', id: second, patch: { opacity: 0.5 } });
  doc.changeLayer({ type: 'select', id: first });
  sync();
  // A tap that changes nothing leaves the field focused on the first layer.
  pointer(input, 'pointerdown', 120);
  pointer(input, 'pointerup', 120);
  doc.changeLayer({ type: 'select', id: second });
  sync();
  input.blur();
  flush();
  input.focus();
  flush();
  expect(input.value).toBe('50');
  spies.layerAction.mockClear();

  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  flush();
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({ type: 'update', id: second, patch: { opacity: 0.49 } });
});

it('steps the layer shown when the selection moves while the field keeps the keyboard', () => {
  const { input, doc, spies, sync } = mountOpacity();
  const first = doc.state().activeId;
  doc.changeLayer({ type: 'add' });
  sync();
  const second = doc.state().activeId;
  doc.changeLayer({ type: 'update', id: second, patch: { opacity: 0.5 } });
  doc.changeLayer({ type: 'select', id: first });
  sync();
  input.focus();
  flush();
  doc.changeLayer({ type: 'select', id: second });
  sync();
  spies.layerAction.mockClear();

  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  flush();
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({ type: 'update', id: second, patch: { opacity: 0.49 } });
});

/** Mounts the real number part against a reactive document, without engine resources. */
function mountOpacity(look: 'number' | 'slider' = 'number') {
  const created = createRoot((dispose) => {
    disposers.push(dispose);
    return createTestServices();
  });
  const doc = createDocument();
  created.setLayerState(doc.state());
  created.spies.layerAction.mockImplementation((action) => {
    doc.changeLayer(action);
    created.setLayerState(doc.state());
  });
  const { services, spies } = created;
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(
      () => (
        <LegoServicesContext value={services}>
          <PartFrame
            kind="value:layer-opacity"
            span={{ columns: look === 'number' ? 2 : 4, rows: 1 }}
            look={look}
          />
        </LegoServicesContext>
      ),
      host
    )
  );
  flush();
  // The slider look has no field.
  const input = host.querySelector('input') as HTMLInputElement;
  if (input) {
    input.setPointerCapture = vi.fn();
    input.hasPointerCapture = vi.fn(() => true);
  }

  return { host, services, spies, input, doc, sync: () => (created.setLayerState(doc.state()), flush()) };
}

/** Flushes between real pointer events, preserving Solid 2's event-local write timing. */
function pointer(input: HTMLElement, type: string, x: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x });
  Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'pen' } });
  input.dispatchEvent(event);
  flush();
}

it.each([
  { kind: 'value:hue', typed: 120, color: '#00ff00' },
  { kind: 'value:saturation', typed: 50, color: '#ff8080' },
  { kind: 'value:brightness', typed: 50, color: '#800000' },
  { kind: 'value:lightness', typed: 100, color: '#ffffff' }
])('remembers the color a typed $kind gives in Recent colors, not the one before it', ({ kind, typed, color }) => {
  const binding = createRoot((dispose) => {
    disposers.push(dispose);
    const { services } = createTestServices();
    const needs = valueParts.find((part) => part.kind === kind)!.needs(services, typedFrame(kind));
    return { services, needs };
  });
  flush();
  binding.needs.onStart();
  binding.needs.onNumberCommit(typed);
  flush();
  expect(binding.services.properties.get('color.value').read()).toBe(color);
  expect(binding.services.color.recent.colors()).toEqual([color]);
});

/** A live slider frame for running a part definition's `needs` without mounting it. */
function typedFrame(kind: string): PartBinding {
  return {
    width: 140,
    height: 44,
    open: false,
    kind,
    span: { columns: 3, rows: 1 },
    look: 'slider',
    mode: 'live',
    command:
      (command) =>
      (...args) => {
        command(...args);
      },
    onPopup: vi.fn(),
    onOpen: vi.fn(),
    onDone: vi.fn()
  };
}

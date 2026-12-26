// @vitest-environment jsdom
import { createDocument } from '@app-game/paint-core/document';
import { render } from '@solidjs/web';
import { createRoot, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LegoServicesContext } from './LegoServices';
import { PartFrame } from './PartFrame';
import { createTestServices } from './testServices';

// Characterization of which layer the standalone layer parts edit. These pass unchanged on master, whose behavior is the
// product's: edits apply to the layer that is active when they are written, except that an opacity scrub captures the
// active raster layer when the press begins.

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

it('lands a scrubbed opacity on the layer active at the press, however the selection moves meanwhile', () => {
  const { input, doc, spies, select } = mountOpacity();
  const first = doc.state().activeId;
  const second = addLayer(doc, select);
  select(first);
  spies.layerAction.mockClear();

  pointer(input, 'pointerdown', 120);
  pointer(input, 'pointermove', 60);
  select(second);
  pointer(input, 'pointerup', 60);
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({ type: 'update', id: first, patch: { opacity: 0.75 } });
});

it('captures at the press even when the selection moves before the drag starts', () => {
  const { input, doc, spies, select } = mountOpacity();
  const first = doc.state().activeId;
  const second = addLayer(doc, select);
  select(first);
  spies.layerAction.mockClear();

  pointer(input, 'pointerdown', 120);
  select(second);
  pointer(input, 'pointermove', 60);
  pointer(input, 'pointerup', 60);
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({ type: 'update', id: first, patch: { opacity: 0.75 } });
});

it('keeps showing the slid opacity of the layer it began on while the selection moves mid-slide', () => {
  const { host, doc, spies, select } = mountPart('value:layer-opacity', { columns: 4, rows: 1 }, 'slider');
  const first = doc.state().activeId;
  const second = addLayer(doc, select);
  select(first);
  spies.layerAction.mockClear();
  const slider = host.querySelector<HTMLElement>('[role="slider"]')!;
  slider.setPointerCapture = vi.fn();
  slider.hasPointerCapture = vi.fn(() => true);

  pointer(slider, 'pointerdown', 0);
  select(second);
  expect(slider.getAttribute('aria-valuetext')).toBe('0%');
  pointer(slider, 'pointerup', 0);
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({ type: 'update', id: first, patch: { opacity: 0 } });
  expect(slider.getAttribute('aria-valuetext')).toBe('100%');
});

it('scrubs the opacity of a folder as of a layer', () => {
  const { input, doc, spies, sync } = mountOpacity();
  doc.changeLayer({ type: 'add-group' });
  sync();
  const { activeId, nodes } = doc.state();
  expect(nodes.find((node) => node.id === activeId)?.kind).toBe('group');
  spies.layerAction.mockClear();

  pointer(input, 'pointerdown', 120);
  pointer(input, 'pointermove', 60);
  pointer(input, 'pointerup', 60);
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({
    type: 'update',
    id: activeId,
    patch: { opacity: expect.any(Number) }
  });
});

it('writes a typed opacity to the layer active when it is committed', () => {
  const { input, doc, spies, select } = mountOpacity();
  const first = doc.state().activeId;
  const second = addLayer(doc, select);
  select(first);
  spies.layerAction.mockClear();

  input.value = '40';
  select(second);
  input.dispatchEvent(new Event('change', { bubbles: true }));
  flush();
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({ type: 'update', id: second, patch: { opacity: 0.4 } });
});

it('steps the opacity of the layer active at each arrow key', () => {
  const { input, doc, spies, select } = mountOpacity();
  const first = doc.state().activeId;
  const second = addLayer(doc, select);
  select(first);
  spies.layerAction.mockClear();

  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  flush();
  select(second);
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  flush();
  expect(spies.layerAction.mock.calls).toEqual([
    [{ type: 'update', id: first, patch: { opacity: 0.99 } }],
    [{ type: 'update', id: second, patch: { opacity: 0.99 } }]
  ]);
});

it('lets Escape in the opacity field cancel the typing and reach the studio chain', () => {
  const { input, doc, spies, select } = mountOpacity();
  const reached = vi.fn();
  document.addEventListener('keydown', reached);
  disposers.push(() => document.removeEventListener('keydown', reached));
  const first = doc.state().activeId;
  select(addLayer(doc, select));
  select(first);
  spies.layerAction.mockClear();

  input.focus();
  input.value = '40';
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  input.dispatchEvent(escape);
  flush();
  expect(spies.layerAction).not.toHaveBeenCalled();
  expect(input.value).toBe('100');
  expect(escape.defaultPrevented).toBe(false);
  expect(reached).toHaveBeenCalledWith(escape);
});

it('writes a keypad entry to the layer active at OK, and Escape in the keypad writes nothing', () => {
  const { host, doc, spies, select } = mountPart('value:layer-opacity', { columns: 4, rows: 1 }, 'slider');
  const first = doc.state().activeId;
  const second = addLayer(doc, select);
  select(first);
  spies.layerAction.mockClear();

  const keypad = openKeypad(host);
  press(keypad, '5');
  press(keypad, '0');
  select(second);
  button(keypad, 'Done').click();
  flush();
  expect(card()).toBeNull();
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({ type: 'update', id: second, patch: { opacity: 0.5 } });

  spies.layerAction.mockClear();
  const again = openKeypad(host);
  press(again, '7');
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  again.dispatchEvent(escape);
  flush();
  expect(card()).toBeNull();
  expect(spies.layerAction).not.toHaveBeenCalled();
});

it('writes a hardware-key keypad entry to the layer active at Enter', () => {
  const { host, doc, spies, select } = mountPart('value:layer-opacity', { columns: 4, rows: 1 }, 'slider');
  const first = doc.state().activeId;
  const second = addLayer(doc, select);
  select(first);
  spies.layerAction.mockClear();

  const keypad = openKeypad(host);
  key(keypad, '3');
  select(second);
  key(keypad, 'Enter');
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({ type: 'update', id: second, patch: { opacity: 0.03 } });
});

it('lets a knob tap leave no edit open: the knob follows the next layer selected', () => {
  const { host, doc, select, sync } = mountPart('value:layer-opacity', { columns: 1, rows: 1 }, 'knob');
  const first = doc.state().activeId;
  const second = addLayer(doc, select);
  select(first);
  setOpacity(doc, sync, first, 0.5);
  const knob = host.querySelector<HTMLElement>('[role="slider"]')!;
  knob.setPointerCapture = vi.fn();
  expect(knob.getAttribute('aria-valuetext')).toBe('50%');

  pointer(knob, 'pointerdown', 0);
  pointer(knob, 'pointerup', 0);
  select(second);
  expect(knob.getAttribute('aria-valuetext')).toBe('100%');
});

it('lets a number tap closed by Escape leave no edit open: the field follows the next layer selected', () => {
  const { input, doc, spies, select, sync } = mountOpacity();
  const first = doc.state().activeId;
  const second = addLayer(doc, select);
  select(first);
  setOpacity(doc, sync, first, 0.5);
  spies.layerAction.mockClear();

  pointer(input, 'pointerdown', 120);
  pointer(input, 'pointerup', 120);
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  input.blur();
  flush();
  select(second);
  expect(input.value).toBe('100');
  expect(spies.layerAction).not.toHaveBeenCalled();
});

it('closes a number scrub that returns to its start: the next selection and arrow key edit the layer then active', () => {
  const { input, doc, spies, select, sync } = mountOpacity();
  const first = doc.state().activeId;
  const second = addLayer(doc, select);
  select(first);
  setOpacity(doc, sync, first, 0.5);
  spies.layerAction.mockClear();

  pointer(input, 'pointerdown', 120);
  pointer(input, 'pointermove', 60);
  pointer(input, 'pointermove', 120);
  pointer(input, 'pointerup', 120);
  expect(spies.layerAction).not.toHaveBeenCalled();
  select(second);
  expect(input.value).toBe('100');
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  flush();
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({ type: 'update', id: second, patch: { opacity: 0.99 } });
});

it('closes a number scrub held against the clamp: later changes from outside show', () => {
  const { input, doc, spies, sync } = mountOpacity();
  const first = doc.state().activeId;
  spies.layerAction.mockClear();

  pointer(input, 'pointerdown', 120);
  pointer(input, 'pointermove', 180);
  pointer(input, 'pointerup', 180);
  expect(spies.layerAction).not.toHaveBeenCalled();
  setOpacity(doc, sync, first, 0.3);
  expect(input.value).toBe('30');
});

it('applies a picked blend mode to the layer active at the pick', () => {
  const { host, doc, spies, select } = mountPart('layers:blend', { columns: 3, rows: 1 });
  const first = doc.state().activeId;
  const second = addLayer(doc, select);
  select(first);
  spies.layerAction.mockClear();

  host.querySelector<HTMLButtonElement>('[aria-label="Layer blend mode"]')!.click();
  flush();
  select(second);
  document.querySelector<HTMLButtonElement>('[role="option"][data-item="multiply"]')!.click();
  flush();
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({
    type: 'update',
    id: second,
    patch: { blend: 'multiply' }
  });
});

it('offers a folder Pass Through first and blends it as a whole', () => {
  const { host, doc, spies, select } = mountPart('layers:blend', { columns: 3, rows: 1 });
  doc.changeLayer({ type: 'add-group' });
  const { activeId } = doc.state();
  select(activeId);
  spies.layerAction.mockClear();

  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Layer blend mode"]')!;
  expect(trigger.title).toContain('Pass Through');
  trigger.click();
  flush();
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  expect(options[0]!.dataset.item).toBe('pass-through');
  options.find((option) => option.dataset.item === 'multiply')!.click();
  flush();
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({
    type: 'update',
    id: activeId,
    patch: { blend: 'multiply' }
  });
});

it('closes the blend list on Escape without a write, and the key goes no further', () => {
  const { host, doc, spies, select } = mountPart('layers:blend', { columns: 3, rows: 1 });
  const reached = vi.fn();
  document.addEventListener('keydown', reached);
  disposers.push(() => document.removeEventListener('keydown', reached));
  select(addLayer(doc, select));
  spies.layerAction.mockClear();

  host.querySelector<HTMLButtonElement>('[aria-label="Layer blend mode"]')!.click();
  flush();
  const list = document.querySelector('[role="listbox"]')!;
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  list.dispatchEvent(escape);
  flush();
  expect(spies.layerAction).not.toHaveBeenCalled();
  expect(escape.defaultPrevented).toBe(true);
  expect(reached).not.toHaveBeenCalled();
});

it('renames the layer active at the change, trimming, and keeps a blank name out', () => {
  const { host, doc, spies, select } = mountPart('layers:name', { columns: 4, rows: 1 });
  const first = doc.state().activeId;
  const second = addLayer(doc, select);
  select(first);
  spies.layerAction.mockClear();
  const field = host.querySelector('input')!;

  field.dispatchEvent(new FocusEvent('focus'));
  field.value = 'Typed on first';
  select(second);
  // The field shows the layer now selected, whatever was typed for the one before.
  expect(field.value).toBe(doc.state().nodes.find((node) => node.id === second)!.name);
  field.dispatchEvent(new Event('change', { bubbles: true }));
  expect(spies.layerAction).not.toHaveBeenCalled();

  field.value = '  Sketch  ';
  field.dispatchEvent(new Event('change', { bubbles: true }));
  flush();
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({ type: 'update', id: second, patch: { name: 'Sketch' } });

  spies.layerAction.mockClear();
  field.value = '   ';
  field.dispatchEvent(new Event('change', { bubbles: true }));
  expect(spies.layerAction).not.toHaveBeenCalled();
  expect(field.value).toBe('Sketch');
});

it('commits the name field on Enter by blurring and leaves Escape to the studio chain', () => {
  const { host, spies } = mountPart('layers:name', { columns: 4, rows: 1 });
  const reached = vi.fn();
  document.addEventListener('keydown', reached);
  disposers.push(() => document.removeEventListener('keydown', reached));
  const field = host.querySelector('input')!;
  field.focus();
  field.value = 'Edited';
  const blurred = vi.fn();
  field.addEventListener('blur', blurred);
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  expect(blurred).toHaveBeenCalledTimes(1);

  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  field.dispatchEvent(escape);
  expect(escape.defaultPrevented).toBe(false);
  expect(reached).toHaveBeenCalledWith(escape);
  expect(spies.layerAction).not.toHaveBeenCalled();
});

/** Adds a layer, selects it and returns its id. */
function addLayer(doc: ReturnType<typeof createDocument>, select: (id: string) => void) {
  doc.changeLayer({ type: 'add' });
  const id = doc.state().activeId;
  select(id);
  return id;
}

/** Sets a layer's opacity from outside the part, as undo or another panel would. */
function setOpacity(doc: ReturnType<typeof createDocument>, sync: () => void, id: string, opacity: number) {
  doc.changeLayer({ type: 'update', id, patch: { opacity } });
  sync();
}

/** Mounts the layer opacity part against a reactive document, without engine resources. */
function mountOpacity() {
  const mounted = mountPart('value:layer-opacity', { columns: 4, rows: 1 }, 'number');
  const input = mounted.host.querySelector('input')!;
  input.setPointerCapture = vi.fn();
  input.hasPointerCapture = vi.fn(() => true);
  return { ...mounted, input };
}

/** Mounts part `kind` against a reactive document whose layer actions the document applies. */
function mountPart(kind: string, span: { columns: number; rows: number }, look?: 'number' | 'slider' | 'knob') {
  const created = createRoot((dispose) => {
    disposers.push(dispose);
    return createTestServices();
  });
  const doc = createDocument();
  const sync = () => {
    created.setLayerState(doc.state());
    flush();
  };
  const select = (id: string) => {
    doc.changeLayer({ type: 'select', id });
    sync();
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
          <PartFrame kind={kind} span={span} look={look} />
        </LegoServicesContext>
      ),
      host
    )
  );
  flush();
  return { host, doc, spies: created.spies, sync, select };
}

/** Opens the number entry from the slider's value chip and returns its card. */
function openKeypad(host: HTMLElement) {
  const chip = host.querySelector<HTMLElement>('[data-value-chip]')!;
  pointer(chip, 'pointerdown', 0);
  pointer(chip, 'pointerup', 0);
  return card()!;
}

/** The open number entry card, if any. */
function card() {
  return document.querySelector<HTMLElement>('[popover][role="dialog"]');
}

function press(root: Element, name: string) {
  root.querySelector<HTMLButtonElement>(`[data-key="${name}"]`)!.click();
  flush();
}

function key(keypad: Element, name: string) {
  keypad.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  flush();
}

function button(root: Element, text: string) {
  return [...root.querySelectorAll<HTMLButtonElement>('button')].find((element) => element.textContent === text)!;
}

/** Flushes between real pointer events, preserving Solid 2's event-local write timing. */
function pointer(target: EventTarget, type: string, x: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x });
  Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'pen' } });
  target.dispatchEvent(event);
  flush();
}

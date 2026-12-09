// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { createSignal, flush, Show } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { ScrubNumber } from './ScrubNumber';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

it('drags sideways to change the value, in finer steps farther from the field, and commits once', () => {
  const { input, changes, inputs, pointer } = mount({ min: 0, max: 240 });
  pointer('pointerdown', 100, 0);
  pointer('pointermove', 102, 0);
  expect(inputs).toEqual([]);
  // 240 px cross the range, so 60 px move it by 60.
  pointer('pointermove', 160, 0);
  expect(inputs.at(-1)).toBe(110);
  expect(input().value).toBe('110');
  // 120 px below the field (jsdom gives it no height), a movement counts for a third.
  pointer('pointermove', 220, 120);
  expect(inputs.at(-1)).toBe(130);
  pointer('pointerup', 220, 120);
  expect(changes).toEqual([130]);
  expect(document.activeElement).not.toBe(input());
});

it('edits with the keyboard after a tap, steps with the arrows, and keeps the value for an entry that is not a number', () => {
  const { input, changes, pointer } = mount({ min: 0, max: 100 });
  pointer('pointerdown', 10, 0);
  pointer('pointerup', 11, 0);
  expect(document.activeElement).toBe(input());
  input().value = 'abc';
  input().dispatchEvent(new Event('change', { bubbles: true }));
  expect(changes).toEqual([]);
  expect(input().value).toBe('50');
  input().value = '72,4';
  input().dispatchEvent(new Event('change', { bubbles: true }));
  expect(changes).toEqual([72]);
  flush();
  input().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true }));
  expect(changes.at(-1)).toBe(82);
});

it('wraps angles past their bounds and doubles a logarithmic value every 50 px', () => {
  const angle = mount({ min: -180, max: 180, wrap: true, value: 170 });
  angle.input().value = '270';
  angle.input().dispatchEvent(new Event('change', { bubbles: true }));
  expect(angle.changes).toEqual([-90]);
  dispose?.();

  const radius = mount({ min: 0.5, max: 250, step: 0.5, scale: 'log', value: 8 });
  radius.pointer('pointerdown', 0, 0);
  radius.pointer('pointermove', 50, 0);
  radius.pointer('pointerup', 50, 0);
  expect(radius.changes).toEqual([16]);
});

it('commits once when a controlled parent echoes every input', () => {
  const { changes, pointer } = mount({}, true);
  pointer('pointerdown', 0, 0);
  pointer('pointermove', 10, 0);
  pointer('pointermove', 20, 0);
  pointer('pointerup', 20, 0);
  pointer('lostpointercapture', 20, 0);
  expect(changes).toEqual([70]);
});

it.each(['pointercancel', 'lostpointercapture'])('restores the start value on %s without committing', (event) => {
  const { input, changes, inputs, pointer } = mount({}, true);
  pointer('pointerdown', 0, 0);
  pointer('pointermove', 20, 0);
  pointer(event, 20, 0);
  pointer('pointerup', 20, 0);
  expect(input().value).toBe('50');
  expect(inputs).toEqual([70, 50]);
  expect(changes).toEqual([]);
});

it('does not commit a drag that returns to its start or stays clamped', () => {
  const { changes, pointer } = mount({ min: 50, max: 290 }, true);
  pointer('pointerdown', 0, 0);
  pointer('pointermove', 20, 0);
  pointer('pointermove', 0, 0);
  pointer('pointerup', 0, 0);
  pointer('pointerdown', 0, 0);
  pointer('pointermove', -20, 0);
  pointer('pointerup', -20, 0);
  expect(changes).toEqual([]);
});

it('restores an echoed draft when disposed during a gesture', () => {
  const { changes, inputs, pointer } = mount({}, true);
  pointer('pointerdown', 0, 0);
  pointer('pointermove', 20, 0);
  dispose?.();
  dispose = undefined;
  flush();
  expect(inputs).toEqual([70, 50]);
  expect(changes).toEqual([]);
});

it('unmounts an idle field during a reactive layout change without writing disposed state', () => {
  const [visible, setVisible] = createSignal(true);
  dispose = render(
    () => (
      <Show when={visible()}>
        <ScrubNumber label="Amount" value={50} onChange={() => {}} />
      </Show>
    ),
    document.body
  );
  flush();
  setVisible(false);
  expect(() => flush()).not.toThrow();
  expect(document.querySelector('input')).toBeNull();
});

it('recovers an orphaned press when its pointer is no longer captured', () => {
  const { input, changes, inputs, pointer } = mount({}, true);
  pointer('pointerdown', 0, 0);
  pointer('pointermove', 20, 0);
  input().hasPointerCapture = vi.fn(() => false);
  pointer('pointerdown', 100, 0);
  pointer('pointermove', 110, 0);
  pointer('pointerup', 110, 0);
  expect(inputs).toEqual([70, 50, 60]);
  expect(changes).toEqual([60]);
});

it('keeps a captured press and captures caller state only once', () => {
  const onStart = vi.fn();
  const { pointer, changes } = mount({ onStart });
  pointer('pointerdown', 0, 0);
  pointer('pointerdown', 100, 0);
  pointer('pointermove', 20, 0);
  pointer('pointerup', 20, 0);
  expect(onStart).toHaveBeenCalledOnce();
  expect(changes).toEqual([70]);
});

it('begins a session at the first input only, and ends it with the commit or the cancel', () => {
  const events: string[] = [];
  const { input, pointer } = mount({
    onStart: () => events.push('start'),
    onEnd: () => events.push('end')
  });
  // A press that moves nothing is a tap: it starts and ends a session, and focusing begins none.
  pointer('pointerdown', 10, 0);
  pointer('pointerup', 10, 0);
  expect(document.activeElement).toBe(input());
  expect(events).toEqual(['start', 'end']);

  events.length = 0;
  input().value = '7';
  input().dispatchEvent(new Event('input', { bubbles: true }));
  input().value = '72';
  input().dispatchEvent(new Event('input', { bubbles: true }));
  expect(events).toEqual(['start']);
  input().dispatchEvent(new Event('change', { bubbles: true }));
  expect(events).toEqual(['start', 'end']);

  events.length = 0;
  input().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  expect(events).toEqual(['start', 'end']);

  events.length = 0;
  input().value = '9';
  input().dispatchEvent(new Event('input', { bubbles: true }));
  input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(events).toEqual(['start', 'end']);
});

it('keeps typed text, and steps from it, while the value changes under it', () => {
  const [value, setValue] = createSignal(50);
  const changes: number[] = [];
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => <ScrubNumber label="Amount" value={value()} min={0} max={100} onChange={(next) => changes.push(next)} />,
    host
  );
  flush();
  const input = host.querySelector('input')!;
  input.focus();
  input.value = '37';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  setValue(80);
  flush();
  expect(input.value).toBe('37');

  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  flush();
  expect(changes).toEqual([36]);
  // The step ended the edit: the field shows the value again.
  expect(input.value).toBe('80');
});

it('drops typed text for the value shown when the caller no longer holds the session, and writes nothing for it', () => {
  const [held, setHeld] = createSignal(true);
  const changes: number[] = [];
  const events: string[] = [];
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => (
      <ScrubNumber
        label="Amount"
        value={50}
        held={held()}
        onStart={() => events.push('start')}
        onEnd={() => events.push('end')}
        onChange={(next) => changes.push(next)}
      />
    ),
    host
  );
  flush();
  const input = host.querySelector('input')!;
  input.focus();
  input.value = '37';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  setHeld(false);
  flush();
  expect(input.value).toBe('50');

  input.dispatchEvent(new Event('change', { bubbles: true }));
  expect(changes).toEqual([]);
  expect(events).toEqual(['start', 'end']);

  // The next typing is a new session.
  setHeld(true);
  flush();
  input.value = '20';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  expect(changes).toEqual([20]);
  expect(events).toEqual(['start', 'end', 'start', 'end']);
});

it('cancels typing with Escape, which goes no further, and leaves the value alone', () => {
  const { input, changes } = mount();
  const reached = vi.fn();
  window.addEventListener('keydown', reached);
  input().focus();
  input().value = '12';
  input().dispatchEvent(new Event('input', { bubbles: true }));
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  input().dispatchEvent(escape);
  window.removeEventListener('keydown', reached);
  flush();
  expect(escape.defaultPrevented).toBe(true);
  expect(reached).not.toHaveBeenCalled();
  expect(input().value).toBe('50');
  expect(changes).toEqual([]);
});

function mount(options: Partial<Parameters<typeof ScrubNumber>[0]> = {}, echo = false) {
  const host = document.createElement('div');
  document.body.append(host);
  const changes: number[] = [];
  const inputs: number[] = [];
  dispose = render(() => {
    const [value, setValue] = createSignal(options.value ?? 50);
    return (
      <ScrubNumber
        label="Amount"
        {...options}
        value={value()}
        onInput={(next) => {
          inputs.push(next);
          if (echo) {
            setValue(next);
          }
        }}
        onChange={(next) => {
          changes.push(next);
          setValue(next);
        }}
      />
    );
  }, host);
  flush();
  const input = () => host.querySelector<HTMLInputElement>('input')!;
  input().setPointerCapture = vi.fn();
  input().hasPointerCapture = vi.fn(() => true);
  const pointer = (type: string, x: number, y: number) => {
    const event = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    Object.defineProperty(event, 'pointerType', { value: 'pen' });
    input().dispatchEvent(event);
    flush();
  };
  return { input, changes, inputs, pointer };
}

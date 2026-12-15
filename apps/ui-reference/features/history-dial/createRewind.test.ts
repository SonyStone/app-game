import { createRoot, flush } from 'solid-js';
import { afterEach, expect, it } from 'vitest';
import { createRewind } from './createRewind';

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
});

it('clamps both history ends and reverses without unwinding excess', () => {
  const { send, value, rewind } = setup(1);
  send('pointerdown', 0);
  for (const angle of [-30, -60, -90, -120]) {
    send('pointermove', angle);
  }
  expect(value()).toBe(0);
  send('pointermove', -90);
  expect(value()).toBe(1);
  for (const angle of [-60, -30, 0, 30, 60]) {
    send('pointermove', angle);
  }
  expect(value()).toBe(2);
  send('pointermove', 30);
  expect(value()).toBe(1);
  send('pointerup', 30);
  expect(rewind.dial()).toBeUndefined();
});

it('ignores other previews, foreign pointer moves, pens and palms', () => {
  const { element, send, value, rewind } = setup(1);
  send('pointerdown', 0, { pointerType: 'pen' });
  expect(rewind.dial()).toBeUndefined();
  send('pointerdown', 0, { width: 60, pointerId: 2 });
  expect(rewind.dial()).toBeUndefined();
  send('pointerup', 0, { pointerId: 2 });
  // A separate surface has its own pen-proximity clock.
  const other = setup(1);
  other.send('pointerdown', 0);
  other.send('pointermove', -40, { pointerId: 9 });
  expect(other.value()).toBe(1);
  expect(value()).toBe(1);
  expect(element).not.toBe(other.element);
  other.send('pointercancel', 0);
  expect(other.rewind.dial()).toBeUndefined();
});

it('hands the first finger over before the second press reaches the host', () => {
  const { element, send, rewind } = setup(1);
  const host: number[] = [];
  element.addEventListener('pointerdown', (event) => host.push(event.pointerId));
  send('pointerdown', 0);
  send('pointermove', -30);
  expect(host).toEqual([]);
  send('pointerdown', 90, { pointerId: 2 });
  expect(host).toEqual([1, 2]);
  expect(rewind.dial()).toBeUndefined();
});

it('removes listeners on disposal without reactive writes during cleanup', () => {
  const { send, value, dispose } = setup(1);
  send('pointerdown', 0);
  dispose();
  expect(() => send('pointermove', -60)).not.toThrow();
  expect(value()).toBe(1);
});

function setup(initial: number) {
  const element = document.createElement('div');
  document.body.append(element);
  let index = initial;
  const { rewind, dispose } = createRoot((dispose) => ({
    rewind: createRewind({
      element: () => element,
      center: () => ({ x: 100, y: 100 }),
      index: () => index,
      max: () => 2,
      onChange: (next) => {
        index = next;
      }
    }),
    dispose
  }));
  cleanups.push(dispose);
  flush();
  const send = (type: string, degrees: number, extra: PointerEventInit = {}) => {
    element.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: 'touch',
        clientX: 100 + 60 * Math.cos((degrees * Math.PI) / 180),
        clientY: 100 + 60 * Math.sin((degrees * Math.PI) / 180),
        ...extra
      })
    );
    flush();
  };
  return { element, rewind, dispose, send, value: () => index };
}

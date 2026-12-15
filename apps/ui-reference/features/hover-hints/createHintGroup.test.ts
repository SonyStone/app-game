import { createRoot, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHintGroup } from './createHintGroup';

let dispose: (() => void) | undefined;
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  dispose?.();
  vi.useRealTimers();
  document.body.replaceChildren();
});

it('waits 400 ms cold, switches instantly warm, and cools at 300 ms', () => {
  const h = setup();
  h.enter('first');
  advance(399);
  expect(h.api.shown()).toBeUndefined();
  advance(1);
  expect(h.api.shown()).toEqual({ id: 'first', element: h.button });
  h.leave('first');
  advance(299);
  h.enter('second');
  advance(0);
  expect(h.api.shown()?.id).toBe('second');
  h.leave('second');
  advance(300);
  expect(h.api.warm()).toBe(false);
  h.enter('first');
  advance(399);
  expect(h.api.shown()).toBeUndefined();
  advance(1);
  expect(h.api.shown()?.id).toBe('first');
});

it('cancelled cold entries do not warm the group', () => {
  const h = setup();
  h.enter('first');
  advance(200);
  h.leave('first');
  h.enter('second');
  advance(399);
  expect(h.api.shown()).toBeUndefined();
  expect(h.api.warm()).toBe(false);
  advance(1);
  expect(h.api.shown()?.id).toBe('second');
});

it('supports custom cold, warm and cooldown durations', () => {
  const h = setup({ delay: 50, skipDelay: 20, cooldown: 80 });
  h.enter('first');
  advance(50);
  h.leave('first');
  h.enter('second');
  advance(19);
  expect(h.api.shown()).toBeUndefined();
  advance(1);
  expect(h.api.shown()?.id).toBe('second');
});

it.each(['mouse', 'pen', 'touch'])('a %s press anywhere hides and cancels without a leave', (pointerType) => {
  const h = setup();
  h.enter('first', 'pen');
  h.press(pointerType);
  advance(400);
  expect(h.api.shown()).toBeUndefined();
  h.enter('first', 'pen');
  advance(400);
  expect(h.api.shown()).toBeDefined();
  h.press(pointerType);
  expect(h.api.shown()).toBeUndefined();
});

it('ignores touch and pressed pen entries', () => {
  const h = setup();
  h.enter('first', 'touch');
  advance(1000);
  expect(h.api.shown()).toBeUndefined();
  h.enter('first', 'pen', 1);
  advance(1000);
  expect(h.api.shown()).toBeUndefined();
});

it('shows keyboard focus immediately, retains it on pointerleave, and dismisses on Escape and blur', () => {
  const h = setup();
  vi.spyOn(h.button, 'matches').mockReturnValue(true);
  h.api.on('first').onFocus(h.focusEvent);
  flush();
  expect(h.api.shown()?.id).toBe('first');
  h.leave('first');
  expect(h.api.shown()?.id).toBe('first');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  flush();
  expect(h.api.shown()).toBeUndefined();
  h.api.on('second').onFocus(h.focusEvent);
  flush();
  h.api.on('second').onBlur();
  flush();
  expect(h.api.shown()).toBeUndefined();
});

it('does not reopen through pointer-generated focus', () => {
  const h = setup();
  vi.spyOn(h.button, 'matches').mockReturnValue(false);
  h.press('touch');
  h.api.on('first').onFocus(h.focusEvent);
  flush();
  advance(1000);
  expect(h.api.shown()).toBeUndefined();
});

it('disposes pending timers and listeners without writing signals during cleanup', () => {
  const h = setup();
  h.enter('first');
  dispose?.();
  expect(vi.getTimerCount()).toBe(0);
  advance(1000);
  expect(h.api.shown()).toBeUndefined();
  h.enter('second');
  expect(vi.getTimerCount()).toBe(0);
});

it.each([-1, Infinity, NaN])('rejects invalid durations: %s', (delay) => {
  expect(() => setup({ delay })).toThrow(RangeError);
});

function setup(options: Parameters<typeof createHintGroup>[0] = {}) {
  return createRoot((stop) => {
    dispose = stop;
    const api = createHintGroup<string>(options);
    const button = document.createElement('button');
    document.body.append(button);
    const focusEvent = new FocusEvent('focus');
    Object.defineProperty(focusEvent, 'currentTarget', { value: button });
    flush();
    return {
      api,
      button,
      focusEvent: focusEvent as FocusEvent & { currentTarget: HTMLElement },
      enter(id: string, pointerType = 'mouse', buttons = 0) {
        const event = new MouseEvent('pointerenter', { buttons });
        Object.defineProperties(event, { currentTarget: { value: button }, pointerType: { value: pointerType } });
        api.on(id).onPointerEnter(event as PointerEvent & { currentTarget: HTMLElement });
      },
      leave(id: string) {
        api.on(id).onPointerLeave();
        flush();
      },
      press(pointerType: string) {
        const event = new MouseEvent('pointerdown', { bubbles: true });
        Object.defineProperty(event, 'pointerType', { value: pointerType });
        document.body.dispatchEvent(event);
        flush();
      }
    };
  });
}

function advance(ms: number) {
  vi.advanceTimersByTime(ms);
  flush();
}

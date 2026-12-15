import { createRoot, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createPressMenu, placePressMenu } from './createPressMenu';

const disposers: (() => void)[] = [];
function setup() {
  const onPick = vi.fn();
  const menu = createRoot((dispose) => {
    disposers.push(dispose);
    return createPressMenu<string>({ onPick });
  });
  return {
    menu,
    onPick,
    state: () => {
      flush();
      return menu.state();
    }
  };
}
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  vi.useRealTimers();
});
it('picks exactly once on release over an item, ignoring other pointers', () => {
  const { menu, onPick, state } = setup();
  menu.press(7);
  menu.move(8, 'wrong');
  menu.release(8, 'wrong');
  expect(state().highlighted).toBeUndefined();
  menu.move(7, 'Brush');
  expect(state().highlighted).toBe('Brush');
  menu.release(7, 'Brush');
  menu.release(7, 'Brush');
  expect(onPick.mock.calls).toEqual([['Brush']]);
  expect(state().origin).toBeUndefined();
});
it('latches a tap and an empty release; the next trigger press closes', () => {
  const { menu, state, onPick } = setup();
  menu.press(1);
  menu.release(1, undefined);
  menu.leave();
  expect(state().origin).toBe('press');
  menu.press(2);
  expect(state().origin).toBeUndefined();
  expect(onPick).not.toHaveBeenCalled();
});
it('delays hover opening and closing and cancels closing when crossing the gap', () => {
  vi.useFakeTimers();
  const { menu, state } = setup();
  menu.enter();
  vi.advanceTimersByTime(179);
  expect(state().origin).toBeUndefined();
  vi.advanceTimersByTime(1);
  expect(state().origin).toBe('hover');
  menu.leave();
  vi.advanceTimersByTime(200);
  menu.enter();
  vi.advanceTimersByTime(300);
  expect(state().origin).toBe('hover');
  menu.leave();
  vi.advanceTimersByTime(300);
  expect(state().origin).toBeUndefined();
});
it('promotes hover to press and cancels timers on dismissal and disposal', () => {
  vi.useFakeTimers();
  const { menu, state } = setup();
  menu.enter();
  vi.advanceTimersByTime(180);
  menu.leave();
  menu.press(3);
  vi.advanceTimersByTime(300);
  expect(state().origin).toBe('press');
  menu.cancel(4);
  expect(state().origin).toBe('press');
  menu.cancel(3);
  expect(state().origin).toBeUndefined();
  menu.enter();
  menu.close();
  vi.advanceTimersByTime(180);
  expect(state().origin).toBeUndefined();
  menu.enter();
  disposers.splice(0).forEach((dispose) => dispose());
  expect(vi.getTimerCount()).toBe(0);
});
it('keyboard toggles and explicit choice closes', () => {
  const { menu, state, onPick } = setup();
  menu.toggleKeyboard();
  expect(state().origin).toBe('keyboard');
  menu.pick('Eraser');
  expect(onPick).toHaveBeenCalledWith('Eraser');
  menu.toggleKeyboard();
  menu.toggleKeyboard();
  expect(state().origin).toBeUndefined();
});
it('cancels hover intent before it opens', () => {
  vi.useFakeTimers();
  const { menu, state } = setup();
  menu.enter();
  menu.leave();
  vi.advanceTimersByTime(500);
  expect(state().origin).toBeUndefined();
});
it('places below, flips above and clamps horizontally inside the stage', () => {
  const size = { width: 240, height: 240 };
  const popup = { width: 148, height: 106 };
  expect(placePressMenu({ left: 12, top: 12, width: 38, height: 34 }, popup, size)).toEqual({
    left: 8,
    top: 52,
    above: false
  });
  expect(placePressMenu({ left: 220, top: 194, width: 38, height: 34 }, popup, size)).toEqual({
    left: 84,
    top: 82,
    above: true
  });
});

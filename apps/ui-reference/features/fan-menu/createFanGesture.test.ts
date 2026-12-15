import { createRoot } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createFanGesture } from './createFanGesture';

afterEach(() => vi.useRealTimers());

function setup() {
  vi.useFakeTimers();
  const callbacks = { tap: vi.fn(), change: vi.fn(), carry: vi.fn(), scrub: vi.fn(), finish: vi.fn() };
  let dispose!: () => void;
  const gesture = createRoot((end) => {
    dispose = end;
    return createFanGesture(callbacks);
  });
  return { ...gesture, ...callbacks, dispose, controller: gesture };
}

it('taps only on the initiating pointer and rejects a second press', () => {
  const g = setup();
  expect(g.down(1, { x: 20, y: 20 })).toBe(true);
  expect(g.down(2, { x: 20, y: 20 })).toBe(false);
  g.up(2);
  expect(g.tap).not.toHaveBeenCalled();
  g.up(1);
  expect(g.tap).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(500);
  expect(g.change).not.toHaveBeenCalledWith('adjust');
  g.dispose();
});

it('early movement carries, cancels hold and never taps', () => {
  const g = setup();
  g.down(1, { x: 20, y: 20 });
  g.move(2, { x: 90, y: 20 });
  expect(g.carry).not.toHaveBeenCalled();
  g.move(1, { x: 31, y: 20 });
  vi.advanceTimersByTime(500);
  expect(g.carry).toHaveBeenCalledWith({ x: 11, y: 0 });
  expect(g.change).not.toHaveBeenCalledWith('adjust');
  g.up(1);
  expect(g.tap).not.toHaveBeenCalled();
  g.dispose();
});

it('a hold locks the first scrub axis even when later movement crosses it', () => {
  const g = setup();
  g.down(1, { x: 20, y: 20 });
  vi.advanceTimersByTime(380);
  g.move(1, { x: 29, y: 20 });
  g.move(1, { x: 29, y: 100 });
  expect(g.scrub.mock.calls.map(([axis]) => axis)).toEqual(['opacity', 'opacity']);
  expect(g.carry).not.toHaveBeenCalled();
  g.up(1);
  expect(g.tap).not.toHaveBeenCalled();
  g.dispose();
});

it('cancellation and disposal stop late holds without emitting disposal writes', () => {
  const g = setup();
  g.down(1, { x: 20, y: 20 });
  g.up(1, true);
  expect(g.finish).toHaveBeenCalledWith(true);
  expect(g.tap).not.toHaveBeenCalled();
  g.down(3, { x: 20, y: 20 });
  g.change.mockClear();
  g.dispose();
  vi.advanceTimersByTime(1000);
  expect(g.change).not.toHaveBeenCalled();
});

import { createRoot } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { createTrack } from './createTrack';

it('tracks only the initiating pointer, clamps coordinates and releases capture on disposal', () => {
  const onInput = vi.fn();
  const { track, dispose } = createRoot((dispose) => ({
    track: createTrack({ value: () => ({ x: 0.5, y: 0.5 }), onInput, square: true }),
    dispose
  }));
  const element = document.createElement('div');
  element.getBoundingClientRect = () => ({ left: 10, top: 20, width: 100, height: 80 }) as DOMRect;
  element.setPointerCapture = vi.fn();
  element.hasPointerCapture = vi.fn(() => true);
  element.releasePointerCapture = vi.fn();
  const event = (pointerId: number, clientX = 60, clientY = 40, button = 0) =>
    ({
      pointerId,
      clientX,
      clientY,
      button,
      currentTarget: element,
      preventDefault: vi.fn()
    }) as unknown as PointerEvent & { currentTarget: HTMLElement };

  track.onPointerDown(event(1, 60, 40, 2));
  expect(onInput).not.toHaveBeenCalled();
  track.onPointerDown(event(1));
  expect(onInput).toHaveBeenLastCalledWith({ x: 0.5, y: 0.75 });
  track.onPointerDown(event(2));
  track.onPointerMove(event(2, 110));
  track.onPointerUp(event(2));
  expect(onInput).toHaveBeenCalledTimes(1);
  track.onPointerMove(event(1, 500, -50));
  expect(onInput).toHaveBeenLastCalledWith({ x: 1, y: 1 });
  dispose();
  expect(element.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(1);
  track.onPointerMove(event(1));
  expect(onInput).toHaveBeenCalledTimes(2);
});

it('ends a canceled gesture without accepting further moves', () => {
  const onInput = vi.fn();
  const { track, dispose } = createRoot((dispose) => ({
    track: createTrack({ value: () => ({ x: 0 }), onInput }),
    dispose
  }));
  const element = document.createElement('div');
  element.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 10 }) as DOMRect;
  element.setPointerCapture = vi.fn();
  element.hasPointerCapture = () => true;
  element.releasePointerCapture = vi.fn();
  const event = {
    pointerId: 1,
    clientX: 20,
    clientY: 5,
    button: 0,
    currentTarget: element,
    preventDefault() {}
  } as unknown as PointerEvent & { currentTarget: HTMLElement };
  track.onPointerDown(event);
  track.onPointerCancel(event);
  track.onPointerMove(event);
  expect(onInput).toHaveBeenCalledExactlyOnceWith({ x: 0.2 });
  dispose();
});

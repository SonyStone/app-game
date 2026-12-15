// @vitest-environment jsdom
import { createRoot, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { createViewStrip, positionAt, wheelDistance } from './createViewStrip';

it('maps centers and fractional positions in both reading directions', () => {
  expect(positionAt(20, [10, 30, 90])).toBe(0.5);
  expect(positionAt(60, [90, 30, 10])).toBe(0.5);
  expect(positionAt(-10, [10, 30])).toBe(0);
  expect(positionAt(200, [10, 30])).toBe(1);
  expect(positionAt(200, [90, 30])).toBe(0);
  expect(positionAt(-10, [90, 30])).toBe(1);
  expect(positionAt(10, [])).toBe(0);
  expect(positionAt(10, [30])).toBe(0);
  expect(wheelDistance(3, 'rtl', 1)).toBe(-48);
  expect(wheelDistance(1, 'ltr', 2, 200)).toBe(200);
});

it('interpolates ordered stops, clamps and tolerates an empty route', () => {
  let stops = [0, 10, 30];
  const onScrub = vi.fn();
  const onVisit = vi.fn();
  const { strip, dispose } = createRoot((dispose) => ({
    strip: createViewStrip({ stops: () => stops, interpolate: (a, b, t) => a + (b - a) * t, onScrub, onVisit }),
    dispose
  }));
  strip.scrub(1.25);
  expect(onScrub).toHaveBeenLastCalledWith(15, 1.25);
  strip.scrub(99);
  expect(onScrub).toHaveBeenLastCalledWith(30, 2);
  strip.visit(1);
  expect(onVisit).toHaveBeenLastCalledWith(10, 1);
  stops = [];
  strip.scrub(1);
  strip.visit(1);
  expect(onScrub).toHaveBeenCalledTimes(2);
  expect(onVisit).toHaveBeenCalledTimes(1);
  dispose();
});

it('distinguishes click from scrub, filters pointers, suppresses release clicks and leaves touch alone', () => {
  const onScrub = vi.fn();
  const onVisit = vi.fn();
  const { api, dispose } = createRoot((dispose) => ({
    api: createViewStrip({ stops: () => [0, 10], interpolate: (a, b, t) => a + (b - a) * t, onScrub, onVisit }),
    dispose
  }));
  const row = document.createElement('div');
  row.setPointerCapture = vi.fn();
  row.hasPointerCapture = () => false;
  for (const center of [10, 110]) {
    const button = document.createElement('button');
    button.dataset.viewStop = '';
    button.getBoundingClientRect = () => ({ left: center - 10, width: 20 }) as DOMRect;
    button.scrollIntoView = vi.fn();
    row.append(button);
  }
  api.strip.ref(row);
  flush();
  const pointer = (id: number, x: number, type = 'mouse') =>
    ({ pointerId: id, clientX: x, pointerType: type, button: 0 }) as PointerEvent;
  const move = (id: number, x: number) => {
    const event = new Event('pointermove');
    Object.assign(event, pointer(id, x));
    window.dispatchEvent(event);
  };
  api.strip.onPointerDown(pointer(1, 10));
  move(2, 60);
  move(1, 14);
  expect(onScrub).not.toHaveBeenCalled();
  api.thumbnail(0).onClick({ detail: 1 } as MouseEvent);
  expect(onVisit).toHaveBeenCalledTimes(1);
  move(1, 60);
  expect(onScrub).toHaveBeenLastCalledWith(5, 0.5);
  const up = new Event('pointerup');
  Object.assign(up, pointer(1, 60));
  window.dispatchEvent(up);
  api.thumbnail(1).onClick({ detail: 1 } as MouseEvent);
  expect(onVisit).toHaveBeenCalledTimes(1);
  api.thumbnail(1).onClick({ detail: 0 } as MouseEvent);
  expect(onVisit).toHaveBeenCalledTimes(2);
  api.strip.onPointerDown(pointer(3, 10, 'touch'));
  move(3, 70);
  expect(onScrub).toHaveBeenCalledTimes(1);
  dispose();
  move(1, 80);
  expect(onScrub).toHaveBeenCalledTimes(1);
});

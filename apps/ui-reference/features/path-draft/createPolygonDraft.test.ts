import { createRoot, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createPolygonDraft } from './createPolygonDraft';

let dispose: (() => void) | undefined;
afterEach(() => dispose?.());

function setup(zoom = 1) {
  const onFinish = vi.fn();
  const api = createRoot((stop) => {
    dispose = stop;
    return createPolygonDraft({ toScreen: (p) => ({ x: p.x * zoom, y: p.y * zoom }), onFinish });
  });
  let time = 0;
  const press = (x: number, y: number, elapsed = 500) => {
    time += elapsed;
    api.press({ x, y }, { x: x * zoom, y: y * zoom }, time);
    flush();
  };
  const key = (value: string) => {
    const owned = api.key(value);
    flush();
    return owned;
  };
  return { api, press, key, onFinish };
}

it.each([0.5, 1, 4])('closes within 12 screen px at zoom %s, without repeating the first corner', (zoom) => {
  const h = setup(zoom);
  h.press(0, 0);
  h.press(100, 0);
  h.press(100, 100);
  h.press(12 / zoom, 0);
  expect(h.onFinish).toHaveBeenCalledExactlyOnceWith([
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 }
  ]);
  expect(h.api.points()).toEqual([]);
});

it('keeps the outline open outside the closing target and with fewer than three corners', () => {
  const h = setup();
  h.press(0, 0);
  h.press(100, 0);
  h.press(0, 0);
  expect(h.onFinish).not.toHaveBeenCalled();
  h.press(12.01, 0);
  expect(h.api.points()).toHaveLength(4);
});

it('double-click uses its first press as the final corner and ignores its second position', () => {
  const h = setup();
  h.press(0, 0);
  h.press(100, 0);
  h.press(100, 100);
  h.press(103, 102, 349);
  expect(h.onFinish.mock.calls[0]?.[0]).toHaveLength(3);
  expect(h.onFinish.mock.calls[0]?.[0][2]).toEqual({ x: 100, y: 100 });
});

it.each([
  [350, 0],
  [100, 6]
])('does not double-click at the threshold %s ms / %s px', (elapsed, offset) => {
  const h = setup();
  h.press(0, 0);
  h.press(100, 0);
  h.press(100, 100);
  h.press(100 + offset, 100, elapsed);
  expect(h.onFinish).not.toHaveBeenCalled();
  expect(h.api.points()).toHaveLength(4);
});

it('discards undersized double-clicks and starts clean on the next nearby press', () => {
  const h = setup();
  h.press(10, 10);
  h.press(10, 10, 100);
  expect(h.api.points()).toEqual([]);
  expect(h.onFinish).not.toHaveBeenCalled();
  h.press(10, 10, 100);
  expect(h.api.points()).toHaveLength(1);
});

it('owns only editing keys during a draft and undo releases ownership at zero corners', () => {
  const h = setup();
  for (const key of ['Enter', 'Escape', 'Backspace', 'Delete']) {
    expect(h.key(key)).toBe(false);
  }
  h.press(0, 0);
  h.press(100, 0);
  expect(h.key('a')).toBe(false);
  expect(h.key('Backspace')).toBe(true);
  expect(h.api.points()).toHaveLength(1);
  expect(h.key('Delete')).toBe(true);
  expect(h.key('Escape')).toBe(false);
});

it('Enter commits valid drafts, discards short ones, and Escape cancels without committing', () => {
  const h = setup();
  h.press(0, 0);
  expect(h.key('Enter')).toBe(true);
  expect(h.onFinish).not.toHaveBeenCalled();
  h.press(0, 0, 100);
  h.press(100, 0);
  h.press(100, 100);
  expect(h.key('Enter')).toBe(true);
  expect(h.onFinish).toHaveBeenCalledTimes(1);
  h.press(100, 100, 100);
  expect(h.api.points()).toHaveLength(1);
  expect(h.key('Escape')).toBe(true);
  expect(h.api.points()).toEqual([]);
  expect(h.api.cursor()).toBeUndefined();
  expect(h.onFinish).toHaveBeenCalledTimes(1);
});

it('previews the pointer as a tentative closing vertex without committing it', () => {
  const h = setup();
  h.press(10, 10);
  h.press(80, 10);
  h.api.move({ x: 60, y: 70 });
  flush();
  expect(h.api.preview()).toEqual([
    { x: 10, y: 10 },
    { x: 80, y: 10 },
    { x: 60, y: 70 }
  ]);
  expect(h.api.points()).toHaveLength(2);
  h.key('Backspace');
  expect(h.api.preview()).toEqual([
    { x: 10, y: 10 },
    { x: 60, y: 70 }
  ]);
  h.key('Escape');
  expect(h.api.preview()).toEqual([]);
});

it('Ctrl/Command-click commits its new corner within the same event', () => {
  const h = setup();
  h.press(0, 0);
  h.press(100, 0);
  h.api.press({ x: 100, y: 100 }, { x: 100, y: 100 }, 2000, true);
  flush();
  expect(h.onFinish).toHaveBeenCalledExactlyOnceWith([
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 }
  ]);
  expect(h.api.preview()).toEqual([]);
});

it('Ctrl/Command-click at the starting target does not duplicate the closing corner', () => {
  const h = setup();
  h.press(0, 0);
  h.press(100, 0);
  h.press(100, 100);
  h.api.press({ x: 0, y: 0 }, { x: 0, y: 0 }, 2500, true);
  flush();
  expect(h.onFinish.mock.calls[0]?.[0]).toHaveLength(3);
});

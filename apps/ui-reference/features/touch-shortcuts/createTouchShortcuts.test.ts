import { createRoot, flush } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTouchShortcuts } from './createTouchShortcuts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const point = { x: 50, y: 50 };

function setup() {
  const onTap = vi.fn();
  const onHold = vi.fn();
  let camera = 100;
  const restore = vi.fn((value: number) => {
    camera = value;
  });
  const root = createRoot((dispose) => ({
    shortcuts: createTouchShortcuts({ onTap, onHold, snapshot: () => camera, restore }),
    dispose
  }));
  return {
    ...root,
    onTap,
    onHold,
    restore,
    drift: () => {
      camera = 101;
    },
    camera: () => camera
  };
}

describe('touch shortcut sessions', () => {
  it.each([2, 3, 4])('reports %i fingers once after the final lift, restoring before the callback', (count) => {
    const t = setup();
    t.onTap.mockImplementation(() => expect(t.camera()).toBe(100));
    for (let id = 0; id < count; id++) {
      t.shortcuts.down(id, point);
    }
    t.drift();
    t.shortcuts.move(0, { x: 53, y: 52 });
    vi.advanceTimersByTime(350);
    for (let id = 0; id < count - 1; id++) {
      t.shortcuts.up(id, point);
    }
    expect(t.onTap).not.toHaveBeenCalled();
    t.shortcuts.up(count - 1, point);
    expect(t.onTap).toHaveBeenCalledExactlyOnceWith(count);
    expect(t.restore).toHaveBeenCalledExactlyOnceWith(100);
    t.dispose();
  });

  it('rejects a slow tap and a single short press', () => {
    const t = setup();
    t.shortcuts.down(1, point);
    t.shortcuts.up(1, point);
    t.shortcuts.down(1, point);
    t.shortcuts.down(2, point);
    vi.advanceTimersByTime(351);
    t.shortcuts.up(1, point);
    t.shortcuts.up(2, point);
    expect(t.onTap).not.toHaveBeenCalled();
    expect(t.onHold).not.toHaveBeenCalled();
    t.dispose();
  });

  it('latches pinch movement even when fingers return; checks final release coordinates', () => {
    const t = setup();
    for (const releaseOnly of [false, true]) {
      t.shortcuts.down(1, point);
      t.shortcuts.down(2, point);
      if (!releaseOnly) {
        t.shortcuts.move(1, { x: 61, y: 50 });
        t.shortcuts.move(1, point);
      }
      t.shortcuts.up(1, releaseOnly ? { x: 61, y: 50 } : point);
      t.shortcuts.up(2, point);
    }
    expect(t.onTap).not.toHaveBeenCalled();
    expect(t.restore).not.toHaveBeenCalled();
    t.dispose();
  });

  it('holds once at 500 ms, restores drift and locks navigation through extra contacts', () => {
    const t = setup();
    t.shortcuts.down(1, point);
    t.drift();
    t.shortcuts.move(1, { x: 60, y: 50 });
    vi.advanceTimersByTime(499);
    expect(t.onHold).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    flush();
    expect(t.shortcuts.ring()?.held).toBe(true);
    expect(t.onHold).toHaveBeenCalledExactlyOnceWith(point);
    expect(t.camera()).toBe(100);
    t.shortcuts.down(2, point);
    t.shortcuts.up(1, point);
    expect(t.shortcuts.canNavigate()).toBe(false);
    t.shortcuts.up(2, point);
    expect(t.shortcuts.canNavigate()).toBe(true);
    expect(t.onTap).not.toHaveBeenCalled();
    t.dispose();
  });

  it.each(['move', 'extra', 'cancel', 'up', 'dispose'] as const)('cancels a pending hold on %s', (action) => {
    const t = setup();
    t.shortcuts.down(1, point);
    vi.advanceTimersByTime(200);
    if (action === 'move') {
      t.shortcuts.move(1, { x: 50, y: 61 });
    }
    if (action === 'extra') {
      t.shortcuts.down(2, point);
      t.shortcuts.down(3, point);
      t.shortcuts.up(2, point);
      t.shortcuts.up(3, point);
    }
    if (action === 'cancel') {
      t.shortcuts.cancel();
    }
    if (action === 'up') {
      t.shortcuts.up(1, point);
    }
    if (action === 'dispose') {
      t.dispose();
    }
    vi.advanceTimersByTime(1000);
    expect(t.onHold).not.toHaveBeenCalled();
    if (action !== 'dispose') {
      t.dispose();
    }
  });

  it('ignores foreign moves and releases, then recognizes the next session after cancellation', () => {
    const t = setup();
    t.shortcuts.down(1, point);
    t.shortcuts.move(99, { x: 500, y: 0 });
    t.shortcuts.up(99, point);
    vi.advanceTimersByTime(500);
    expect(t.onHold).toHaveBeenCalledOnce();
    t.shortcuts.cancel();
    t.shortcuts.down(2, point);
    t.shortcuts.down(3, point);
    t.shortcuts.up(2, point);
    t.shortcuts.up(3, point);
    expect(t.onTap).toHaveBeenCalledExactlyOnceWith(2);
    t.dispose();
  });
});

import { createRoot, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { clampFrame, createScrubber, frameAt } from './createScrubber';

it('maps viewport coordinates to nearest zero-based frames and clamps both ends', () => {
  const rect = { left: 100, width: 240 };
  expect([0, 100, 101, 220, 340, 999].map((x) => frameAt(x, rect, 121))).toEqual([0, 0, 1, 60, 120, 120]);
  expect(clampFrame(12.7, 10)).toBe(9);
  expect(clampFrame(-4, 10)).toBe(0);
  expect(frameAt(120, rect, 1)).toBe(0);
});

it('ignores collapsed or tiny tracks, empty clips and nonfinite geometry', () => {
  for (const width of [0, 0.1, -1, NaN, Infinity]) {
    expect(frameAt(10, { left: 0, width }, 20)).toBeUndefined();
  }
  for (const frames of [0, -1, NaN, Infinity]) {
    expect(frameAt(10, { left: 0, width: 100 }, frames)).toBeUndefined();
  }
});

it.each([true, false])(
  'pauses at press and restores prior playing=%s exactly once, ignoring foreign pointers',
  (initiallyPlaying) => {
    let playing = initiallyPlaying;
    let current = 0;
    const finish = vi.fn(() => {
      playing = initiallyPlaying;
    });
    const start = vi.fn(() => {
      playing = false;
      return finish;
    });
    const { scrubber, dispose } = createRoot((dispose) => ({
      scrubber: createScrubber({
        frames: () => 121,
        current: () => current,
        loaded: () => [],
        onSeek: (frame) => {
          current = frame;
        },
        onScrubStart: start
      }),
      dispose
    }));
    flush();
    const element = document.createElement('div');
    element.getBoundingClientRect = () => ({ left: 100, width: 240 }) as DOMRect;
    element.addEventListener('pointerdown', (event) =>
      scrubber.track.onPointerDown(event as PointerEvent & { currentTarget: HTMLElement })
    );
    element.dispatchEvent(pointer('pointerdown', 160, 7));
    expect(playing).toBe(false);
    expect(current).toBe(30);
    window.dispatchEvent(pointer('pointermove', 340, 8));
    window.dispatchEvent(pointer('pointerup', 340, 8));
    expect(current).toBe(30);
    expect(finish).not.toHaveBeenCalled();
    window.dispatchEvent(pointer('pointermove', 220, 7));
    expect(current).toBe(60);
    window.dispatchEvent(pointer('pointerup', 300, 7));
    window.dispatchEvent(pointer('pointerup', 300, 7));
    expect(current).toBe(100);
    expect(playing).toBe(initiallyPlaying);
    expect(start).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledOnce();
    dispose();
  }
);

it('seeks with arrows, Shift, Home and End and clips buffered segments without filling gaps', () => {
  let current = 40;
  const { scrubber, dispose } = createRoot((dispose) => ({
    scrubber: createScrubber({
      frames: () => 101,
      current: () => current,
      loaded: () => [
        [-10, 20],
        [40, 60],
        [90, 200],
        [30, 20],
        [200, 220]
      ],
      onSeek: (frame) => {
        current = frame;
      }
    }),
    dispose
  }));
  for (const [key, shiftKey, expected] of [
    ['ArrowRight', false, 41],
    ['ArrowLeft', true, 31],
    ['Home', false, 0],
    ['ArrowDown', false, 0],
    ['End', false, 100],
    ['ArrowUp', false, 100]
  ] as const) {
    scrubber.track.onKeyDown(new KeyboardEvent('keydown', { key, shiftKey }));
    expect(current).toBe(expected);
  }
  expect(scrubber.buffered()).toEqual([
    { left: 0, width: 21 / 101 },
    { left: 40 / 101, width: 21 / 101 },
    { left: 90 / 101, width: 11 / 101 }
  ]);
  dispose();
});

it('finishes cancellation but skips callbacks and further seeking after disposal', () => {
  const finish = vi.fn();
  const seek = vi.fn();
  const { scrubber, dispose } = createRoot((dispose) => ({
    scrubber: createScrubber({
      frames: () => 121,
      current: () => 0,
      loaded: () => [],
      onSeek: seek,
      onScrubStart: () => finish
    }),
    dispose
  }));
  flush();
  const element = document.createElement('div');
  element.getBoundingClientRect = () => ({ left: 100, width: 240 }) as DOMRect;
  element.addEventListener('pointerdown', (event) =>
    scrubber.track.onPointerDown(event as PointerEvent & { currentTarget: HTMLElement })
  );
  const down = () => element.dispatchEvent(pointer('pointerdown', 160, 7));
  down();
  window.dispatchEvent(pointer('pointercancel', 160, 7));
  expect(finish).toHaveBeenCalledOnce();
  down();
  dispose();
  window.dispatchEvent(pointer('pointermove', 340, 7));
  window.dispatchEvent(pointer('pointerup', 340, 7));
  expect(finish).toHaveBeenCalledOnce();
  expect(seek).toHaveBeenCalledTimes(2);
});

function pointer(type: string, clientX: number, pointerId: number) {
  return Object.assign(new MouseEvent(type, { clientX, button: 0, bubbles: true }), { pointerId });
}

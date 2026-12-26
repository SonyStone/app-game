// @vitest-environment jsdom
import type { GroupBlendMode } from '@app-game/paint-core/document';
import { err, ok } from 'neverthrow';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { engineError } from '../../shared/errors';
import { blendModeCatalog } from './blendModeCatalog';
import { createBlendPictures, type DrawBlendPictures } from './createBlendPictures';

const modes = blendModeCatalog.map(({ id }) => id);
const camera = { x: 5, y: 6, zoom: 0.5, angle: 0, mirrored: false };
const picture = (mode: GroupBlendMode) => ({ mode, width: 1, height: 1, pixels: new Uint8ClampedArray(4) });

let dispose: (() => void) | undefined;
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.useRealTimers();
});

it('asks for a few modes at a time, all of the part the engine chose, and shows them when all are there', async () => {
  const draw = vi.fn<DrawBlendPictures>(async (_, modes) => ok({ camera, pictures: modes.map(picture) }));
  const { pictures } = follow(draw);
  expect(pictures()).toBeUndefined();
  await vi.advanceTimersByTimeAsync(0);
  flush();
  expect(draw.mock.calls.flatMap(([, asked]) => asked)).toEqual(modes);
  expect(Math.max(...draw.mock.calls.map(([, asked]) => asked.length))).toBeLessThan(10);
  expect(draw.mock.calls.map((call) => call[3])).toEqual([undefined, camera, camera]);
  const shown = pictures();
  expect(shown instanceof Map && [...shown.keys()]).toEqual(modes);
});

it('says that the modes are alike when they make no difference, and stops asking', async () => {
  const draw = vi.fn<DrawBlendPictures>(async () => ok(null));
  const { pictures } = follow(draw);
  await vi.advanceTimersByTimeAsync(0);
  flush();
  expect(pictures()).toBe('alike');
  expect(draw).toHaveBeenCalledOnce();
});

it('shows samples when the engine cannot draw, but keeps pictures it already has', async () => {
  const failing: DrawBlendPictures = async () => err(engineError('failed', 'No.'));
  const { pictures } = follow(failing);
  await vi.advanceTimersByTimeAsync(0);
  flush();
  expect(pictures()).toBe('alike');

  dispose!();
  const draw = vi.fn<DrawBlendPictures>(async (_, modes) => ok({ camera, pictures: modes.map(picture) }));
  const later = follow(draw);
  await vi.advanceTimersByTimeAsync(0);
  flush();
  const shown = later.pictures();
  draw.mockImplementation(failing);
  later.change();
  await vi.advanceTimersByTimeAsync(1000);
  flush();
  expect(later.pictures()).toBe(shown);
});

it('follows a series of changes once it ends, and another layer at once', async () => {
  const draw = vi.fn<DrawBlendPictures>(async (_, modes) => ok({ camera, pictures: modes.map(picture) }));
  const { change, setLayer } = follow(draw);
  await vi.advanceTimersByTimeAsync(0);
  draw.mockClear();
  for (let step = 0; step < 5; step++) {
    change();
    await vi.advanceTimersByTimeAsync(50);
  }

  expect(draw).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(500);
  expect(draw).toHaveBeenCalledTimes(3);

  draw.mockClear();
  setLayer('other');
  flush();
  await vi.advanceTimersByTimeAsync(0);
  expect(draw.mock.calls.map(([layer]) => layer)).toEqual(['other', 'other', 'other']);

  draw.mockClear();
  change();
  dispose!();
  await vi.advanceTimersByTimeAsync(1000);
  expect(draw).not.toHaveBeenCalled();
});

function follow(draw: DrawBlendPictures) {
  return createRoot((end) => {
    dispose = end;
    const [layer, setLayer] = createSignal('ink');
    const [drawing, setDrawing] = createSignal({});
    const pictures = createBlendPictures({ draw, layer, modes: () => modes, drawing });
    flush();
    return {
      pictures,
      setLayer,
      change: () => {
        setDrawing({});
        flush();
      }
    };
  });
}

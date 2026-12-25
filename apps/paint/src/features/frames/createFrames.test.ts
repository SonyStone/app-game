// @vitest-environment jsdom
import { defaultCamera, type Camera } from '@app-game/paint-core/camera';
import type { PaintCommand } from '@app-game/paint-core/protocol';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createFrames, frameRegion } from './createFrames';
import { framesFeature } from './framesFeature';

beforeEach(() => {
  vi.spyOn(console, 'warn');
});

afterEach(() => {
  history.replaceState(null, '', '/');
  const warn = vi.mocked(console.warn);
  const strictReads = warn.mock.calls.filter(([message]) => String(message).includes('[STRICT_READ_UNTRACKED]'));
  warn.mockRestore();
  expect(strictReads).toEqual([]);
});

it('adds frames covering the view, names, renames and removes them, and saves them with the document', () => {
  const { frames, sent, dispose } = setup();
  const first = frames.add()!;
  flush();
  // The view is 800 × 600 CSS pixels at 200%, centered on (100, 50).
  expect(first).toMatchObject({ name: 'Frame 1', left: -100, top: -100, width: 400, height: 300 });
  expect(frames.activeFrame()?.id).toBe(first.id);
  const second = frames.add()!;
  expect(second.name).toBe('Frame 2');

  frames.resize(second.id, { left: 10.4, top: -3.6, width: 0.2, height: 50.2 });
  flush();
  expect(frames.frames()[1]).toMatchObject({ left: 10, top: -4, width: 1, height: 51 });
  frames.rename(first.id, '  Cover  ');
  frames.remove(second.id);
  flush();
  expect(frames.frames().map((frame) => frame.name)).toEqual(['Cover']);
  expect(frames.activeFrame()).toBeUndefined();
  expect(frames.rename(first.id, '   ')).toBe(false);

  const saved = sent.filter((command) => command.type === 'feature').at(-1)!;
  expect(framesFeature.read({ frames: saved.type === 'feature' && saved.command })).toEqual({
    frames: [{ ...first, name: 'Cover' }]
  });
  dispose();
});

it('puts a new frame around the lasso selection when there is one', () => {
  const { frames, setSelection, dispose } = setup();
  setSelection([
    { x: 10.5, y: 20 },
    { x: 60, y: 22.2 },
    { x: 30, y: 80.1 }
  ]);
  flush();
  expect(frames.add()).toMatchObject({ left: 10, top: 20, width: 50, height: 61 });
  dispose();
});

it('watches the active frame for the layers in it and shows a frame upright in the view', () => {
  const { frames, sent, camera, dispose } = setup();
  const frame = frames.add()!;
  flush();
  expect(sent.filter((command) => command.type === 'watch-regions').at(-1)).toEqual({
    type: 'watch-regions',
    regions: { [frameRegion]: { left: -100, top: -100, width: 400, height: 300 } }
  });

  frames.activate(undefined);
  flush();
  expect(sent.at(-1)).toEqual({ type: 'watch-regions', regions: {} });

  frames.goTo(frame.id);
  flush();
  expect(camera()).toMatchObject({ x: 100, y: 50, zoom: 1.8, angle: 0 });
  dispose();
});

it('takes the frames of a loaded document and opens a linked frame once it exists', () => {
  history.replaceState(null, '', '/#frame=b%2F1');
  const { frames, setRestored, camera, dispose } = setup();
  const loaded = { frames: [{ id: 'b/1', name: 'Linked', left: 1000, top: 0, width: 200, height: 100 }] };
  setRestored({ frames: loaded });
  flush();
  expect(frames.activeFrame()?.name).toBe('Linked');
  expect(camera()).toMatchObject({ x: 1100, y: 50 });
  expect(frames.linkTo('b/1')).toBe(`${location.origin}/#frame=b%2F1`);
  dispose();
});

it('composes two frame additions in one event and keeps the newer draft through the first reply', async () => {
  const { frames, setRestored, dispose } = setup();
  const firstReply = Promise.withResolvers<void>();
  const secondReply = Promise.withResolvers<void>();
  try {
    const first = frames.add(undefined, () => firstReply.promise)!;
    const second = frames.add(undefined, () => secondReply.promise)!;
    expect(frames.frames().map(({ name }) => name)).toEqual(['Frame 1', 'Frame 2']);

    const published = { frames: [first], active: first.id };
    setRestored({ frames: published });
    firstReply.resolve();
    await firstReply.promise;
    flush();
    expect(frames.activeFrame()?.id).toBe(second.id);

    // The second command was refused, so the controller returns to the reported frames when its reply arrives.
    secondReply.resolve();
    await secondReply.promise;
    flush();
    expect(frames.frames()).toEqual([first]);
    expect(frames.activeFrame()?.id).toBe(first.id);
  } finally {
    dispose();
  }
});

it('stages frame data before sending and restores the previous draft if send throws', () => {
  const { frames, dispose } = setup();
  try {
    const first = frames.add()!;
    const failure = new Error('Transport closed');
    expect(() => frames.add(undefined, () => {
      expect(frames.frames().map(({ name }) => name)).toEqual(['Frame 1', 'Frame 2']);
      throw failure;
    })).toThrow(failure);
    expect(frames.frames()).toEqual([first]);
    flush();
    expect(frames.activeFrame()).toEqual(first);
  } finally {
    dispose();
  }
});

function setup() {
  return createRoot((dispose) => {
    const sent: Extract<PaintCommand, { type: 'feature' | 'watch-regions' }>[] = [];
    const [camera, setCamera] = createSignal<Camera>({ ...defaultCamera(), x: 100, y: 50, zoom: 2, angle: 0.3 });
    const [restored, setRestored] = createSignal<Record<string, unknown>>();
    const [selection, setSelection] = createSignal<readonly { x: number; y: number }[]>([]);
    const [size] = createSignal({ width: 800, height: 600 });
    const [canUpdate] = createSignal(true);
    const frames = createFrames({
      features: restored,
      canUpdate,
      send: (command) => {
        if (canUpdate()) {
          sent.push(command);
        }
      },
      navigate: setCamera,
      camera,
      size,
      selection
    });
    flush();
    return { frames, sent, camera, setRestored, setSelection, dispose };
  });
}

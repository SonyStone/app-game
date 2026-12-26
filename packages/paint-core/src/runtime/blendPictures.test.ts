import { expect, it, vi } from 'vitest';
import { createRendererDouble } from '../../tests/fixtures/rendererDouble';
import { defaultCamera, screenToWorld, type Camera, type ViewSize } from '../camera';
import { createDocument, type GroupBlendMode } from '../document';
import type { ShownLayer } from '../layerTree';
import { closeUp, differingArea, drawBlendPictures, type BlendPicture } from './blendPictures';

const view = { width: 1000, height: 500 };
const size = { width: 30, height: 20 };

it('draws the layer in each mode where the modes differ, and leaves the drawing as it is', async () => {
  const { runtime, draw, renderer, document, modesDrawn, show, cameras } = start((mode, x, y) => (mode === 'multiply' && x === 6 && y === 4 ? 255 : 0));
  const { revision } = document;
  const reply = await draw(['normal', 'hue']);
  expect(reply.result.value.pictures.map(({ mode, width, height }: BlendPicture) => [mode, width, height])).toEqual([
    ['normal', 30, 20],
    ['hue', 30, 20]
  ]);
  // The whole view first, small, to find the place.
  expect(modesDrawn()).toEqual(['normal', 'multiply', 'screen', 'difference', 'normal', 'hue']);
  const { camera } = reply.result.value;
  expect(camera.zoom).toBeCloseTo(size.width / 200);
  expect(camera.x).toBeCloseTo(((6.5 - 15) / 30) * view.width);

  show.mockClear();
  await draw(['color'], camera);
  expect(modesDrawn()).toEqual(['color']);
  expect(cameras.at(-1)).toEqual(camera);

  expect(document.revision).toBe(revision);
  expect(document.active.blend).toBe('normal');
  expect(renderer.releaseTarget).toHaveBeenCalledTimes(2);
  expect(runtime.view.camera).toEqual(defaultCamera());
});

it('answers with nothing where the modes make no difference, and with an error for a layer that is gone', async () => {
  const { draw, modesDrawn, renderer } = start(() => 0);
  expect((await draw(['normal', 'hue'])).result).toEqual({ ok: true, value: null });
  expect(modesDrawn()).toHaveLength(4);
  expect(renderer.releaseTarget).toHaveBeenCalledOnce();
  expect((await draw(['normal'], undefined, 'gone')).result.ok).toBe(false);
});

it('finds the box of the differences without the few farthest out', () => {
  const blank = picture('normal', 100, 100, () => 0);
  expect(differingArea([blank, blank])).toBeUndefined();
  const block = (x: number, y: number) => x >= 20 && x < 40 && y >= 50 && y < 80;
  expect(differingArea([blank, picture('hue', 100, 100, (x, y) => (block(x, y) ? 90 : 0))])).toEqual({ left: 20, top: 50, right: 40, bottom: 80 });
  expect(differingArea([blank, picture('hue', 100, 100, (x, y) => (block(x, y) || (x === 99 && y === 0) ? 90 : 0))])).toEqual({
    left: 20,
    top: 50,
    right: 40,
    bottom: 80
  });
});

it('keeps a close-up inside the view, turned as the view is, and no nearer than a fifth of it', () => {
  const small = { width: 300, height: 150 };
  const camera = { x: 40, y: 10, zoom: 0.5, angle: 0.4, mirrored: true };
  const corner = closeUp({ left: 0, top: 0, right: 4, bottom: 4 }, camera, small, size);
  expect(corner).toMatchObject({ angle: 0.4, mirrored: true });
  expect(corner.zoom).toBeCloseTo((0.5 * 30) / 60);
  const middle = screenToWorld({ x: 30, y: 20 }, camera, small);
  expect(corner.x).toBeCloseTo(middle.x);
  expect(corner.y).toBeCloseTo(middle.y);
  // Wider than the picture is, the view gives all of its height.
  expect(closeUp({ left: 0, top: 0, right: 300, bottom: 150 }, camera, small, size).zoom).toBeCloseTo((0.5 * 30) / 225);
});

/** A runtime with one layer, whose renderer shows `color(mode, x, y)` as gray for the layer's mode. */
function start(color: (mode: GroupBlendMode, x: number, y: number) => number) {
  let shown: { mode: GroupBlendMode; width: number; height: number };
  const show = vi.fn(async (layers: ShownLayer[], camera: Camera, size: ViewSize) => {
    shown = { mode: layers[0]!.blend, ...size };
    cameras.push(camera);
  });
  const cameras: Camera[] = [];
  const renderer = createRendererDouble({
    render: show,
    renderRefined: show,
    readPresented: vi.fn(async () => {
      const { width, height, pixels } = picture(shown.mode, shown.width, shown.height, (x, y) => color(shown.mode, x, y));
      return { width, height, data: pixels };
    })
  });
  vi.stubGlobal('OffscreenCanvas', class {});
  const document = createDocument();
  const post = vi.fn();
  const runtime = { document, frame: { renderer, lost: false }, post, view: { camera: defaultCamera(), size: view } };
  return {
    renderer,
    show,
    cameras,
    document,
    runtime,
    modesDrawn: () => show.mock.calls.map(([layers]) => layers[0]!.blend),
    async draw(modes: GroupBlendMode[], camera?: ReturnType<typeof defaultCamera>, layer = document.active.id) {
      await drawBlendPictures(runtime as unknown as Parameters<typeof drawBlendPictures>[0], {
        type: 'blend-pictures', requestId: 'r', layer, modes, size, ...(camera ? { camera } : {})
      });
      return post.mock.lastCall![0];
    }
  };
}

function picture(mode: GroupBlendMode, width: number, height: number, gray: (x: number, y: number) => number): BlendPicture {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index++) {
    pixels.fill(gray(index % width, Math.floor(index / width)), index * 4, index * 4 + 3);
  }

  return { mode, width, height, pixels };
}

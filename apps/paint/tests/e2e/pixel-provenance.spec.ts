import type { PaintPage } from './support/fixtures';
import { expect, test } from './support/fixtures';

/** The paper under transparent pixels, in 0–255 channel values: `paperColor` of the renderer's `shaders`. */
const paper = [0.98, 0.974, 0.957].map((channel) => channel * 255);

for (const mode of ['worker', 'main'] as const) {
  test(`inspectPixel explains the exact pixel the canvas presents, in ${mode}`, async ({ paint }) => {
    const { page } = paint;
    const initial = await paint.goto(mode);
    expect(initial.camera).toMatchObject({ angle: 0, mirrored: false });
    const base = initial.activeId;

    await dispatch(paint, 'color.set', { color: '#d03030' });
    await stroke(paint, [{ x: 360, y: 400 }, { x: 440, y: 405 }, { x: 520, y: 400 }, { x: 600, y: 395 }]);
    await dispatch(paint, 'layer.add');
    await dispatch(paint, 'layer.setBlend', { blend: 'multiply' });
    await dispatch(paint, 'layer.setOpacity', { opacity: 0.7 });
    await dispatch(paint, 'color.set', { color: '#3070e0' });
    await stroke(paint, [{ x: 440, y: 380 }, { x: 480, y: 410 }, { x: 520, y: 430 }]);
    const state = await paint.waitSettled();
    const [, top] = state.layers.map(({ id }) => id);
    expect(state.layers.map(({ blend }) => blend)).toEqual(['normal', 'multiply']);

    // Sample along the second stroke's path: where it covers the first stroke, only it, and the edge of its brush.
    const probes = [{ x: 480, y: 410 }, { x: 440, y: 380 }, { x: 600, y: 395 }, { x: 481, y: 417 }, { x: 600, y: 600 }];
    let blended = 0;
    for (const screen of probes) {
      const point = documentPixel(state, screen);
      const inspected = await page.evaluate((target) => window.__paintDebug!.inspectPixel(target), point);

      expect(inspected).toMatchObject({ inBounds: true, revision: state.revision, transient: null });
      expect(inspected.layers.map(({ layerId }) => layerId)).toEqual([base, top]);
      expect(inspected.layers[1]).toMatchObject({ blendMode: 'multiply', opacity: 0.7, drawn: true });
      expect(inspected.layers[1]!.compositedRgba).toEqual(inspected.finalRgba);
      expect(inspected.documentHash).toBe(await page.evaluate(() => window.__paintDebug!.getDocumentHash()));
      expect(inspected.repro.finalRgba).toEqual(inspected.finalRgba);
      blended += Number(inspected.layers[0]!.rawRgba![3] > 0 && inspected.layers[1]!.rawRgba![3] > 0);

      // Stored pixels agree with the layer readbacks of the same pixel.
      for (const layer of inspected.layers) {
        const pixels = await page.evaluate(
          ({ id, x, y }) => window.__paintDebug!.readLayerPixels(id, { x, y, width: 1, height: 1 }),
          { id: layer.layerId, ...point }
        );
        expect([...Uint8Array.from(atob(pixels.data), (character) => character.charCodeAt(0))]).toEqual(layer.rawRgba);
      }

      // The presented device pixel is the composite over the paper, to the byte, as `readPresented` adds the paper.
      const presented = await presentedPixel(paint, state, point);
      const [red, green, blue, alpha] = inspected.finalRgba;
      const expected = [red, green, blue].map((channel, index) =>
        Math.round(channel + paper[index]! * (1 - alpha / 255))
      );
      expect(presented, `pixel ${point.x},${point.y}`).toEqual([...expected, 255]);
    }

    // The probes must include pixels of both layers blended, or the test proves nothing about the blend mode.
    expect(blended).toBeGreaterThan(0);
    await paint.assertNoUnexpectedErrors();
  });
}

async function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  const result = await page.evaluate(([operator, args]) => window.__paintDebug!.dispatch(operator as string, args), [id, params]);
  expect(result).toEqual({ status: 'ok' });
  await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().queue.outstandingRequests)).toBe(0);
}

async function stroke(paint: PaintPage, path: { x: number; y: number }[]) {
  await paint.page.evaluate((points) =>
    window.__paintDebug!.synthStroke({
      coordinates: 'viewport',
      points: points.map((point, index) => ({ ...point, time: index * 40, pressure: 1 }))
    }), path);
  await paint.waitSettled();
}

type State = Awaited<ReturnType<PaintPage['waitSettled']>>;

/** The document pixel under viewport point `screen` while the camera is unrotated and unmirrored. */
function documentPixel({ camera, canvas }: State, screen: { x: number; y: number }) {
  return {
    x: Math.floor(camera.x + (screen.x - canvas.width / 2) / camera.zoom),
    y: Math.floor(camera.y + (screen.y - canvas.height / 2) / camera.zoom)
  };
}

/** The presented RGBA of the device pixel at the center of document pixel `point`. */
async function presentedPixel({ page }: PaintPage, { camera, canvas }: State, point: { x: number; y: number }) {
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  const device = {
    x: Math.floor(((point.x + 0.5 - camera.x) * camera.zoom + canvas.width / 2) * dpr),
    y: Math.floor(((point.y + 0.5 - camera.y) * camera.zoom + canvas.height / 2) * dpr)
  };
  const readout = await page.evaluate(
    (rect) => window.__paintDebug!.readPresentedPixels({ ...rect, width: 1, height: 1 }), device
  );
  return [...Uint8Array.from(atob(readout.data), (character) => character.charCodeAt(0))];
}

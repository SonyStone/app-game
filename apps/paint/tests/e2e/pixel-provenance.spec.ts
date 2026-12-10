import type { PaintPage } from './support/fixtures';
import { expect, test } from './support/fixtures';

type Rgba = [number, number, number, number];

/** The paper under transparent pixels, in 0–255 channel values: `paperColor` of the renderer's `shaders`. */
const paper = [0.98, 0.974, 0.957].map((channel) => channel * 255);

for (const mode of ['worker', 'main'] as const) {
  test(`inspectPixel explains the composed pixel the canvas presents, in ${mode}`, async ({ paint }) => {
    const { page } = paint;
    const initial = await paint.goto(mode);
    expect(initial.camera).toMatchObject({ angle: 0, mirrored: false });
    const base = initial.activeId;

    // Draw around the middle of the view at 100%, so the pixels sampled below stay in view once it is magnified.
    await dispatch(paint, 'camera.reset');
    const { canvas } = await paint.waitSettled();
    const [cx, cy] = [Math.round(canvas.width / 2), Math.round(canvas.height / 2)];
    await dispatch(paint, 'color.set', { color: '#d03030' });
    await stroke(paint, [{ x: cx - 36, y: cy }, { x: cx - 12, y: cy + 4 }, { x: cx + 12, y: cy }, { x: cx + 36, y: cy - 4 }]);
    await dispatch(paint, 'layer.add');
    await dispatch(paint, 'layer.setBlend', { blend: 'multiply' });
    const opacity = await page.evaluate(() => window.__paintDebug!.dispatch('layer.setOpacity', { opacity: 0.7 }));
    expect(opacity).toMatchObject({ status: 'committed', requestId: expect.any(String) });
    await dispatch(paint, 'color.set', { color: '#3070e0' });
    await stroke(paint, [{ x: cx - 12, y: cy - 16 }, { x: cx, y: cy - 2 }, { x: cx + 12, y: cy + 10 }]);
    const state = await paint.waitSettled();
    const [, top] = state.layers.map(({ id }) => id);
    expect(state.layers.map(({ blend }) => blend)).toEqual(['normal', 'multiply']);

    // Sample along the second stroke's path: where it covers the first stroke, only it, and the edge of its brush.
    const probes = [
      { x: cx, y: cy - 2 }, { x: cx - 12, y: cy - 16 }, { x: cx + 36, y: cy - 4 }, { x: cx + 1, y: cy + 4 }, { x: cx + 40, y: cy + 30 }
    ].map((screen) => documentPixel(state, screen));

    // Magnify so that every document pixel covers a block of composed pixels: its center is then a flat texel of the
    // composed image whatever the view's size, and the composed readout shows the document pixel itself.
    await dispatch(paint, 'camera.zoomBy', { factor: 8 });
    const magnified = await paint.waitSettled();
    expect(magnified.camera).toMatchObject({ angle: 0, mirrored: false, zoom: 8 });
    const dpr = await page.evaluate(() => window.devicePixelRatio);
    const { frame } = await readComposed(paint, { x: 0, y: 0, width: 1, height: 1 });
    // The swapchain read below uses the same coordinates, which holds while the render scale is the device ratio.
    expect(frame.width).toBe(Math.round(magnified.canvas.width * dpr));
    const scale = frame.width / magnified.canvas.width;
    expect(Number.isInteger(8 * scale)).toBe(true);

    let blended = 0;
    let baseOnly = 0;
    for (const point of probes) {
      const device = composedPixelOf(magnified, scale, point);
      expect(device.x).toBeGreaterThanOrEqual(0);
      expect(device.y).toBeGreaterThanOrEqual(0);
      expect(device.x).toBeLessThan(frame.width);
      expect(device.y).toBeLessThan(frame.height);
      const inspected = await page.evaluate((target) => window.__paintDebug!.inspectPixel(target), point);

      expect(inspected).toMatchObject({ inBounds: true, revision: state.revision, transient: null });
      // A live device is measured; an assumed rounding would hide broken wiring behind the one-level tolerance below.
      expect(inspected.repro.document.halfRoundingAssumed).toBe(false);
      expect(inspected.layers.map(({ layerId }) => layerId)).toEqual([base, top]);
      expect(inspected.layers[1]).toMatchObject({ blendMode: 'multiply', opacity: 0.7, drawn: true });
      expect(inspected.layers[1]!.compositedRgba).toEqual(inspected.finalRgba);
      expect(inspected.documentHash).toBe(await page.evaluate(() => window.__paintDebug!.getDocumentHash()));
      expect(inspected.repro.finalRgba).toEqual(inspected.finalRgba);
      blended += Number(inspected.layers[0]!.rawRgba![3] > 0 && inspected.layers[1]!.rawRgba![3] > 0);
      baseOnly += Number(inspected.layers[0]!.rawRgba![3] > 0 && inspected.layers[1]!.rawRgba![3] === 0);

      // Stored pixels agree with the layer readbacks of the same pixel.
      for (const layer of inspected.layers) {
        const pixels = await page.evaluate(
          ({ id, x, y }) => window.__paintDebug!.readLayerPixels(id, { x, y, width: 1, height: 1 }),
          { id: layer.layerId, ...point }
        );
        expect(bytes(pixels.data)).toEqual(layer.rawRgba);
      }

      // The renderer's composed pixel, before paper, is the probe's final color give or take one level: the probe
      // stores levels as the device does, but the GPU's own float arithmetic (the multiply blend, the 0.7 opacity)
      // can round a value across a level differently from the CPU, so a device may differ by one in a channel.
      const { data } = await readComposed(paint, { ...device, width: 1, height: 1 });
      const composed = bytes(data);
      // Where the multiply layer is empty only the base's stored pixel shows, which no blend arithmetic can round: exact.
      const tolerance = inspected.layers[1]!.rawRgba![3] > 0 ? 1 : 0;
      composed.forEach((value, channel) => {
        expect(Math.abs(value - inspected.finalRgba[channel]!), `composed pixel of ${point.x},${point.y}`).toBeLessThanOrEqual(tolerance);
      });

      // The swapchain shows the composed pixel over the paper, which covers the camera and the present pass: exact,
      // from the renderer's own composed byte.
      const presented = bytes((await page.evaluate((rect) => window.__paintDebug!.readPresentedPixels(rect), {
        ...device, width: 1, height: 1
      })).data);
      const [red, green, blue, alpha] = composed as Rgba;
      const expected = [red, green, blue].map((channel, index) =>
        Math.round(channel + paper[index]! * (1 - alpha / 255))
      );
      expect(presented, `presented pixel of ${point.x},${point.y}`).toEqual([...expected, 255]);
    }

    // The probes must include pixels of both layers blended, or the test proves nothing about the blend mode.
    expect(blended).toBeGreaterThan(0);
    // And a base-only pixel, or the exact comparison above never runs on painted bytes.
    expect(baseOnly).toBeGreaterThan(0);
    await paint.assertNoUnexpectedErrors();
  });
}

async function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  const result = await page.evaluate(([operator, args]) => window.__paintDebug!.dispatch(operator as string, args), [id, params]);
  expect(result).toMatchObject({ status: 'committed', requestId: expect.any(String) });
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

/** The composed image, in backing pixels; see `PaintDebugApi.readComposedPixels`. */
function readComposed({ page }: PaintPage, rect: { x: number; y: number; width: number; height: number }) {
  return page.evaluate((target) => window.__paintDebug!.readComposedPixels(target), rect);
}

/** The composed pixel at the center of document pixel `point` for an unrotated, unmirrored camera, `scale` pixels per CSS pixel. */
function composedPixelOf({ camera, canvas }: State, scale: number, point: { x: number; y: number }) {
  return {
    x: Math.floor(((point.x + 0.5 - camera.x) * camera.zoom + canvas.width / 2) * scale),
    y: Math.floor(((point.y + 0.5 - camera.y) * camera.zoom + canvas.height / 2) * scale)
  };
}

function bytes(base64: string) {
  return [...Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))];
}

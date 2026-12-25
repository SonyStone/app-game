import { createDocument, TILE_BYTES } from '@app-game/paint-core/document';
import { createPaintRenderer } from '@app-game/paint-core/gpu/renderer';

/**
 * Checks frames that start from the kept image of the layers below the one that changes (`createStackMemory`), on a
 * drawing of Normal, Multiply and clipped layers and a folder: a frame reached by dragging a layer's opacity must have
 * the pixels of the same frame drawn afresh and of an exact render.
 */
export async function verifyStackReuse(report: (message: string) => void) {
  for (const zoom of [1, 1.7]) {
    for (const dragged of ['Second wash', 'Shade', 'Inside', 'Top'] as const) {
      const { doc, ids } = drawing();
      const setOpacity = (opacity: number) =>
        doc.changeLayer({ type: 'update', id: ids[dragged], patch: { opacity } });

      const drag = await open(zoom);
      const fresh = await open(zoom);
      try {
        await drag.settle(doc.layers);
        for (const opacity of [0.9, 0.7, 0.35]) {
          setOpacity(opacity);
          await drag.render(doc.layers);
        }

        if (!drag.reused()) {
          throw new Error(`Dragging the opacity of ${dragged} composited the layers below it again.`);
        }

        const shown = await drag.pixels();
        await fresh.settle(doc.layers);
        const expected = await fresh.pixels();
        const reused = difference(shown, expected);
        await fresh.render(doc.layers, true);
        const exact = difference(expected, await fresh.pixels());
        report(`${dragged} at zoom ${zoom}: ${reused} from a fresh frame, ${exact} from an exact one`);

        if (reused) {
          throw new Error(`Dragging the opacity of ${dragged} left other pixels than drawing the same frame afresh.`);
        }

        if (exact) {
          throw new Error(`An interactive frame differs from the exact one by ${exact} levels.`);
        }

        // Paint under the dragged layer, then drag on: the kept image is out of date.
        const changes = paint(doc, ids.Paper, [40, 200, 90], (x, y) => 200 - Math.floor((x + y) / 4));
        for (const view of [drag, fresh]) {
          view.restore(changes, doc.layers);
          await view.settle(doc.layers);
        }

        setOpacity(0.6);
        await drag.render(doc.layers);
        await fresh.render(doc.layers, true);
        const repainted = difference(await drag.pixels(), await fresh.pixels());
        if (repainted) {
          throw new Error(`The drawing under ${dragged} stayed as it was before it was painted on (${repainted} levels).`);
        }
      } finally {
        drag.destroy();
        fresh.destroy();
      }
    }
  }
}

/** Paper, two Normal washes, Ink (Multiply) with Shade clipped to it, a Screen folder of two layers, and Top. */
function drawing() {
  const doc = createDocument();
  const ids: Record<string, string> = { Paper: doc.activeId };
  const add = (
    name: string,
    color: [number, number, number],
    alpha: (x: number, y: number) => number,
    parentId: string | null = null
  ) => {
    doc.changeLayer({ type: 'add', place: { parentId, side: 'above' } });
    ids[name] = doc.activeId;
    paint(doc, doc.activeId, color, alpha);
  };

  paint(doc, doc.activeId, [250, 240, 220], (x) => 255 - Math.floor(x / 2));
  add('Wash', [30, 120, 200], (x, y) => (x * 3 + y) % 256);
  add('Second wash', [220, 60, 90], (x, y) => (x + y * 5) % 256);
  add('Ink', [20, 60, 160], (x, y) => (x + y) % 256);
  doc.changeLayer({ type: 'update', id: ids.Ink!, patch: { blend: 'multiply' } });
  add('Shade', [200, 200, 40], (_x, y) => y);
  doc.changeLayer({ type: 'update', id: ids.Shade!, patch: { clipping: true } });
  doc.changeLayer({ type: 'add-group' });
  const folder = doc.activeId;
  doc.changeLayer({ type: 'update', id: folder, patch: { blend: 'screen' } });
  add('Inside', [90, 90, 30], (x) => x, folder);
  add('Inside above', [10, 160, 30], (_x, y) => 255 - y, folder);
  add('Top', [255, 255, 255], (x, y) => (x * y) % 200);
  return { doc, ids: ids as Record<'Paper' | 'Second wash' | 'Shade' | 'Inside' | 'Top', string> };
}

/** Fills tile 0,0 of layer `layerId` with `color` at the alpha `alpha(x, y)`. Returns the change. */
function paint(
  doc: ReturnType<typeof createDocument>,
  layerId: string,
  color: [number, number, number],
  alpha: (x: number, y: number) => number
) {
  const pixels = new Uint8Array(TILE_BYTES);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const a = alpha(x, y);
      pixels.set([...color.map((channel) => Math.round((channel * a) / 255)), a], (y * 256 + x) * 4);
    }
  }

  const before = doc.layers.find((layer) => layer.id === layerId)!.tiles.get('0,0');
  const changes = [{ layerId, key: '0,0', before, after: pixels }];
  doc.commit(changes);
  return changes;
}

/** A renderer with a page atlas over tile 0,0. */
async function open(zoom: number) {
  const errors: string[] = [];
  const canvas = new OffscreenCanvas(256, 256);
  let refined = 0;
  const renderer = await createPaintRenderer(canvas, (message) => errors.push(message), {
    virtualTexture: true,
    onRefine: () => refined++
  });
  type Layers = Parameters<typeof renderer.render>[0];
  const render = async (layers: Layers, exact = false) => {
    const camera = { x: 128, y: 128, zoom, angle: 0, mirrored: false };
    await renderer.render(layers, camera, { width: 256, height: 256 }, 1, exact);
    await renderer.submitted();
    if (errors.length) {
      throw new Error(errors.join('\n'));
    }
  };

  return {
    render,
    destroy: () => renderer.destroy(),
    restore: renderer.restore,
    /** Layers the latest frame did not composite again. */
    reused: () => renderer.stats().reusedLayers,

    /** Draws until every page is on the screen. */
    async settle(layers: Layers) {
      let seen: number;
      do {
        seen = refined;
        await render(layers);
        await renderer.whenOverviewIdle?.();
      } while (seen !== refined);
    },

    async pixels() {
      const bitmap = await createImageBitmap(await canvas.convertToBlob());
      const copy = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
      copy.drawImage(bitmap, 0, 0);
      return copy.getImageData(0, 0, 256, 256).data;
    }
  };
}

/** The largest difference between two images in any channel. */
function difference(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  let largest = 0;
  for (let index = 0; index < a.length; index++) {
    largest = Math.max(largest, Math.abs(a[index]! - b[index]!));
  }

  return largest;
}

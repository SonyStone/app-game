import { createRibbonBrushSolver } from '@app-game/paint-core/gpu/solvers/ribbonBrushSolver';
import { createBrushResources } from '@app-game/abr-paint/resources';
import { defaultBrush, type Brush, type Sample } from '@app-game/paint-core/brush';
import { defaultCamera } from '@app-game/paint-core/camera';
import type { PaintRenderer } from '@app-game/paint-core/composition/contracts';
import { ribbonBrush } from '@app-game/paint-core/composition/ribbonBrushEngine';
import { studioBrushRecipe } from '@app-game/paint-core/composition/studioBrushRecipe';
import { createDocument, type Layer } from '@app-game/paint-core/document';
import { createPaintRenderer } from '@app-game/paint-core/gpu/renderer';
import { readPaintFile, writePaintFile } from '@app-game/paint-core/testing/paintFile';
import { createRegionHistory } from '@app-game/paint-core/regionHistory';
import { snapshotDocument } from '@app-game/paint-core/storage';
import { createRawProcessor } from '@app-game/paint-core/strokeProcessors';
import { planeHash } from '@app-game/paint-core/testing/tileHash';
import { unpackTile, type TileData } from '@app-game/paint-core/tilePixels';
import { createMainThreadEndpoint } from '../browser/mainThreadEndpoint';
import { createPaintEvents } from '../browser/paintEvents';

/** Exercises the registered ribbon engine, GPU eviction/revisit, region history and portable file round trips. */
export async function verifyRibbonBrush(report: (message: string) => void) {
  const errors: string[] = [];
  const parsed = { nibAngle: 0, nibAspect: 0.02 };
  const renderer = await createPaintRenderer(new OffscreenCanvas(560, 220), (message) => errors.push(message), {
    brushSolvers: {
      ink: async (root) => {
        const solver = await createRibbonBrushSolver(root);
        return {
          ...solver,
          prepare(layer, brush, settings) {
            if (settings !== parsed) {
              throw new Error('The engine’s parsed settings did not reach its selected solver.');
            }

            return solver.prepare(layer, brush, settings);
          }
        };
      }
    },
    cacheTiles: 1
  });
  const selection = ribbonBrush.select({ nibAngle: 0, nibAspect: 0.15 });
  const brush: Brush = {
    ...defaultBrush(),
    stroke: { ...defaultBrush().stroke, mode: 'none' },
    engine: selection,
    size: 32,
    flow: 1,
    color: '#d04070',
    opacity: 0.8
  };
  const samples = [
    [20, 64, 1],
    [520, 64, 1],
    [520, 160, 1],
    [40, 160, 0.3]
  ].map(([x, y, pressure], time) => ({ x: x!, y: y!, pressure: pressure!, time }));
  const frame = async (layers: Layer[]) => {
    await renderer.render(layers, { ...defaultCamera(), x: 280, y: 110 }, { width: 560, height: 220 }, 1);
    return (await renderer.readPresented()).data;
  };
  const equal = (a: Uint8ClampedArray, b: Uint8ClampedArray) => a.length === b.length && a.every((v, i) => v === b[i]);
  const cache = createBrushResources();
  const resources = cache.open();
  const expected = '4f59777fd051b3cc';
  try {
    for (const batched of [false, true]) {
      renderer.reset();
      const doc = createDocument();
      const blankFrame = await frame(doc.layers);
      const session = studioBrushRecipe.engines[selection.id]({
        layer: doc.active,
        brush,
        settings: selection.settings,
        resources,
        processor: {
          ...createRawProcessor(),
          preview: () => [{ x: 75, y: 205, pressure: 1, time: 8 }]
        },
        renderer
      });
      if (batched) {
        await session.add(samples);
      } else {
        for (const sample of samples) {
          await session.add([sample]);
        }
      }

      const actual = await frame(doc.layers);
      session.preview(true);
      if (equal(await frame(doc.layers), actual)) {
        throw new Error('Ribbon preview did not draw its tail.');
      }

      session.preview(false);
      if (!equal(await frame(doc.layers), actual)) {
        throw new Error('Removing the ribbon tail changed the live stroke.');
      }

      doc.commit(await session.finish());
      const paintedFrame = await frame(doc.layers);
      if (equal(blankFrame, paintedFrame) || !equal(actual, paintedFrame)) {
        throw new Error('Committed ribbon differs from the live GPU pixels.');
      }

      const painted = planeHash(doc.active.tiles);
      if (painted !== expected || doc.active.tiles.size !== 3) {
        throw new Error(`Expected three ribbon tiles with hash ${expected}, got ${doc.active.tiles.size} with hash ${painted}.`);
      }

      const history = createRegionHistory(async (pixels) => unpackTile(await memoryTile(pixels)));
      const changed = (x: number, y: number) => history.changedAt(doc.undoSteps()[0]!, doc.activeId, { x, y });
      // A horizontal nib draws a narrow horizontal line and a wide vertical one.
      if (!(await changed(240, 64)) || (await changed(240, 72)) || !(await changed(509, 100))) {
        throw new Error('Unexpected ribbon footprint in region history.');
      }

      renderer.restore(doc.undo()!, doc.layers);
      if (!equal(await frame(doc.layers), blankFrame)) {
        throw new Error('Ribbon undo did not restore the empty plane.');
      }

      renderer.restore(doc.redo()!, doc.layers);
      if (!equal(await frame(doc.layers), paintedFrame)) {
        throw new Error('Ribbon redo changed tile hashes.');
      }

      const file = await writePaintFile(snapshotDocument(doc.nodes, doc.activeId, defaultCamera()), memoryTile);
      const loaded = await readPaintFile(file);
      renderer.reset();
      if (!equal(await frame(loaded.layers), paintedFrame) || planeHash(loaded.layers[0]!.tiles) !== painted) {
        throw new Error('Ribbon tile hashes changed after .paint reload.');
      }
    }

    await verifyThinEdge(renderer, brush, parsed);
    await verifyRuntimeStroke(brush, samples, expected);
    await renderer.submitted();
    if (errors.length) {
      throw new Error(errors.join('\n'));
    }

    report(`Ribbon tiles ${expected} match across input batches, undo/redo and .paint reload.`);
  } finally {
    resources.release();
    cache.dispose();
    renderer.destroy();
  }
}

/** Checks subpixel coverage and touched tiles on both sides of the tile boundary, including copied marks. */
async function verifyThinEdge(renderer: PaintRenderer, brush: Brush, settings: { nibAspect: number }) {
  renderer.reset();
  const doc = createDocument();
  const point = { x: 238, y: 64, radius: 16, flow: 1 };
  const mark = { ...point, start: point, end: point, nib: { cos: 1, sin: 0, aspect: settings.nibAspect } };
  await renderer.begin(doc.active, brush, 'ink', settings);
  let rejected = false;
  try {
    await renderer.paint([mark, point]);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('swept nib')) {
      throw error;
    }

    rejected = true;
  }

  if (!rejected || (await renderer.finish()).length) {
    throw new Error('A malformed mark touched a ribbon tile.');
  }

  await renderer.begin(doc.active, brush, 'ink', settings);
  await renderer.paint([structuredClone(mark)]);
  const changes = await renderer.finish();
  doc.commit(changes);
  if (changes.map((change) => change.key).join() !== '0,0') {
    throw new Error('A ribbon ending at x=254 touched an invisible tile.');
  }
  for (const x of [255, 256, 260]) {
    if ((await renderer.readCommittedPixel(doc.active, { x, y: 63 }))[3] !== 0) {
      throw new Error(`Ribbon coverage escaped its cap at x=${x}.`);
    }
  }

  const end = { ...point, x: 272 };
  await renderer.begin(doc.active, brush, 'ink', settings);
  const segment = { ...mark, end };
  await renderer.paint([segment]);
  const crossing = await renderer.finish();
  doc.commit(crossing);
  if (
    crossing
      .map((change) => change.key)
      .sort()
      .join() !== '0,0,1,0'
  ) {
    throw new Error('A crossing ribbon must touch exactly the two visible tiles.');
  }
  for (const x of [255, 256]) {
    for (const y of [62, 63, 64, 65]) {
      const alpha = (await renderer.readCommittedPixel(doc.active, { x, y }))[3]!;
      const expected = y === 63 || y === 64 ? Math.round(0.32 * brush.opacity * 255) : 0;
      if (Math.abs(alpha - expected) > 1) {
        throw new Error(`Ribbon at (${x}, ${y}) has alpha ${alpha}, expected ${expected}.`);
      }
    }
  }

  let missingId: unknown;
  try {
    await renderer.begin(doc.active, brush, undefined, settings);
  } catch (cause) {
    missingId = cause;
  }
  if (!(missingId instanceof Error) || !missingId.message.includes('explicit solver ID')) {
    throw new Error('Settings without a solver ID must be rejected at contact.');
  }
}

/** The production Studio recipe decodes the selection and routes commands through strokeService. */
async function verifyRuntimeStroke(brush: Brush, samples: Sample[], expected: string) {
  const runtime = createMainThreadEndpoint();
  const events = createPaintEvents();
  events.attach(runtime);
  try {
    const ready = events.wait('ready');
    runtime.postMessage({
      type: 'init',
      canvas: document.createElement('canvas'),
      size: { width: 560, height: 220 },
      dpr: 1,
      storageName: `live:ribbon-${crypto.randomUUID()}`
    });
    await ready;

    const download = events.wait('download');
    runtime.postMessage({ type: 'begin', brush, samples: samples.slice(0, 1) });
    runtime.postMessage({ type: 'samples', samples: samples.slice(1) });
    runtime.postMessage({ type: 'end' });
    runtime.postMessage({ type: 'download' });
    const file = await readPaintFile((await download).blob);
    if (planeHash(file.layers[0]!.tiles) !== expected) {
      throw new Error('Runtime brush selection produced different ribbon tiles.');
    }
  } finally {
    runtime.terminate();
  }
}

async function memoryTile(pixels: TileData) {
  if (!(pixels instanceof Uint8Array)) {
    throw new Error('Expected an in-memory tile.');
  }

  return pixels;
}

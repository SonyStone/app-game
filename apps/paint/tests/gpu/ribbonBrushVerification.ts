import { createBrushResources } from '@app-game/abr-paint/resources';
import { defaultBrush } from '@app-game/paint-core/brush';
import { defaultCamera } from '@app-game/paint-core/camera';
import { ribbonBrush } from '@app-game/paint-core/composition/ribbonBrushEngine';
import { studioBrushRecipe } from '@app-game/paint-core/composition/studioBrushRecipe';
import { createDocument } from '@app-game/paint-core/document';
import { createPaintRenderer } from '@app-game/paint-core/gpu/renderer';
import { readPaintFile, writePaintFile } from '@app-game/paint-core/paintFile';
import { createRegionHistory } from '@app-game/paint-core/regionHistory';
import { snapshotDocument } from '@app-game/paint-core/storage';
import { createRawProcessor } from '@app-game/paint-core/strokeProcessors';
import { planeHash } from '@app-game/paint-core/tileHash';
import { unpackTile, type TileData } from '@app-game/paint-core/tilePixels';

/** Exercises the registered ribbon engine, GPU eviction/revisit, region history and portable file round trips. */
export async function verifyRibbonBrush(report: (message: string) => void) {
  const errors: string[] = [];
  const renderer = await createPaintRenderer(new OffscreenCanvas(256, 256), (message) => errors.push(message), {
    cacheTiles: 1
  });
  const selection = ribbonBrush.select({ nibAngle: 0, nibAspect: 0.15 });
  const brush = { ...defaultBrush(), engine: selection, size: 32, flow: 1, color: '#d04070', opacity: 0.8 };
  const samples = [
    [20, 64, 1],
    [520, 64, 1],
    [520, 160, 1],
    [40, 160, 0.3]
  ].map(([x, y, pressure], time) => ({ x: x!, y: y!, pressure: pressure!, time }));
  let expected: string | undefined;
  try {
    for (const batched of [false, true]) {
      renderer.reset();
      const doc = createDocument();
      const empty = planeHash(doc.active.tiles);
      const session = studioBrushRecipe.engines[selection.id]({
        layer: doc.active,
        brush,
        settings: selection.settings,
        resources: createBrushResources().open(),
        processor: createRawProcessor(),
        renderer
      });
      if (batched) {
        await session.add(samples);
      } else {
        for (const sample of samples) {
          await session.add([sample]);
        }
      }

      doc.commit(await session.finish());
      const painted = planeHash(doc.active.tiles);
      if (painted === empty || doc.active.tiles.size !== 3 || (expected !== undefined && painted !== expected)) {
        throw new Error(`Ribbon tile hashes differ across batches or the stroke is empty: ${painted}`);
      }

      expected = painted;
      const history = createRegionHistory(async (pixels) => unpackTile(await memoryTile(pixels)));
      const changed = (x: number, y: number) => history.changedAt(doc.undoSteps()[0]!, doc.activeId, { x, y });
      // A horizontal nib draws a narrow horizontal line and a wide vertical one.
      if (!(await changed(240, 64)) || (await changed(240, 72)) || !(await changed(509, 100))) {
        throw new Error('Unexpected ribbon footprint in region history.');
      }

      renderer.restore(doc.undo()!, doc.layers);
      if (planeHash(doc.active.tiles) !== empty) {
        throw new Error('Ribbon undo did not restore the empty plane.');
      }

      renderer.restore(doc.redo()!, doc.layers);
      if (planeHash(doc.active.tiles) !== painted) {
        throw new Error('Ribbon redo changed tile hashes.');
      }

      const file = await writePaintFile(snapshotDocument(doc.nodes, doc.activeId, defaultCamera()), memoryTile);
      const loaded = await readPaintFile(file);
      if (planeHash(loaded.layers[0]!.tiles) !== painted) {
        throw new Error('Ribbon tile hashes changed after .paint reload.');
      }
    }

    await renderer.submitted();
    if (errors.length) {
      throw new Error(errors.join('\n'));
    }

    report(`Ribbon tiles ${expected} match across input batches, undo/redo and .paint reload.`);
  } finally {
    renderer.destroy();
  }
}

async function memoryTile(pixels: TileData) {
  if (!(pixels instanceof Uint8Array)) {
    throw new Error('Expected an in-memory tile.');
  }

  return pixels;
}

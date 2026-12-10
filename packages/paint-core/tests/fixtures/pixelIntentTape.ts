import { TILE_SIZE } from '../../src/brush';
import { defaultCamera } from '../../src/camera';
import { createDocument } from '../../src/document';
import { createIntentCapture } from '../../src/intentLog/capture';
import { createIntentClock } from '../../src/intentLog/clock';
import { snapshotDocument } from '../../src/storage';
import { TILE_BYTES } from '../../src/tilePixels';

export const pixelTapeRect = { x: 15, y: 15, width: 2, height: 2 };
export const pixelTapeRgba = [255, 0, 0, 255, 0, 255, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255];

/** Hides an opaque blue cover to expose the red/green boundary in the saved raster under it. */
export async function pixelIntentTape(version: 1 | 2 = 2) {
  let id = 0;
  const document = createDocument({ allocateId: () => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}` });
  const bottom = document.activeId;
  document.changeLayer({ type: 'add' });
  const top = document.activeId;
  const tile = new Uint8Array(TILE_BYTES);
  const cover = new Uint8Array(TILE_BYTES);
  for (let offset = 0; offset < TILE_BYTES; offset += 4) {
    const red = offset / 4 % TILE_SIZE < 16;
    tile.set(red ? [255, 0, 0, 255] : [0, 255, 0, 255], offset);
    cover.set([0, 0, 255, 255], offset);
  }
  document.commit([
    { layerId: bottom, key: '0,0', before: undefined, after: tile },
    { layerId: top, key: '0,0', before: undefined, after: cover }
  ]);

  const camera = { ...defaultCamera(), x: 16, y: 16 };
  const capture = createIntentCapture(createIntentClock().clock, { generation: 1, seq: 1 });
  await capture.seal({
    snapshot: snapshotDocument(document.nodes, top, camera),
    read: async (tile) => {
      if (tile instanceof Uint8Array) {
        return tile;
      }

      throw new Error('The baseline fixture keeps its tiles in memory.');
    },
    view: { camera, size: { width: 32, height: 32 }, dpr: 1 },
    revisions: { document: document.revision, layer: document.layerRevision },
    tools: undefined, controls: undefined, deviceLimits: { maxTextureDimension2D: 4096, maxTextureArrayLayers: 256 }
  });
  capture.admit(2, { type: 'layer', action: { type: 'update', id: top, patch: { visible: false } } });
  capture.dispatch(2);
  capture.complete(2);
  capture.stop();
  const tape = await capture.exportTape();
  if (version === 1) {
    tape.header.engine = 1;
    delete tape.header.revisions;
    delete tape.header.featureInterruptsStroke;
  }

  return tape;
}

import { defaultBrush, TILE_SIZE } from '../../src/brush';
import { defaultCamera } from '../../src/camera';
import { createDocument } from '../../src/document';
import { createIntentCapture } from '../../src/intentLog/capture';
import { createIntentClock } from '../../src/intentLog/clock';
import { snapshotDocument } from '../../src/storage';
import type { PaintSymmetry } from '../../src/symmetry';
import { TILE_BYTES } from '../../src/tilePixels';

/** Includes the dab and the unpainted red/green boundary in the baseline. */
export const pixelTapeRect = { x: 13, y: 15, width: 4, height: 2 };
/** Expected presented bytes in both tape versions. */
export const pixelTapeRgba = [
  255, 255, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255,
  255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255
];

/** Exposes the saved raster and paints a hard yellow dab through fenced raw input. */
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
  const timeline = createIntentClock();
  const capture = createIntentCapture(timeline.clock, { generation: 1, seq: 1 });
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
  const hide = { type: 'update', id: top, patch: { visible: false } } as const;
  const select = { type: 'select', id: bottom } as const;
  for (const [seq, action] of [[2, hide], [3, select]] as const) {
    capture.admit(seq, { type: 'layer', action });
    capture.dispatch(seq);
    document.changeLayer(action);
    capture.complete(seq);
  }

  const defaults = defaultBrush();
  const brush = {
    ...defaults, color: '#ffff00', size: 1, hardness: 1, flow: 1, pressureSize: false,
    stroke: { ...defaults.stroke, mode: 'none' as const }
  };
  const sample = { x: 13.5, y: 15.5, pressure: 1, time: 1 };
  await timeline.advanceTo(1000);
  capture.admit(4, { type: 'begin', brush, samples: [sample], seed: 7, lod: 0 });
  capture.dispatch(4);
  const symmetry = { mode: 'off', x: 0, y: 0, angle: 0, segments: 6, visible: true } satisfies PaintSymmetry;
  capture.stroke(4, {
    recipeVersion: 1, target: { type: 'pixels', id: bottom }, documentRevision: document.revision,
    brush, engineId: 'round', processorId: 'none', solverId: 'round', resourceIds: [], seed: 7, clip: undefined,
    brushLod: 0, adaptiveQuality: true, view: camera, modifiers: undefined, features: { symmetry }
  });
  // Admit the release before the first presentation fence completes.
  await timeline.advanceTo(2000);
  capture.admit(5, { type: 'end' });
  capture.complete(4);
  capture.dispatch(5);
  capture.complete(5);
  capture.stop();
  const tape = await capture.exportTape();
  if (version === 1) {
    tape.header.engine = 1;
    delete tape.header.revisions;
    delete tape.header.featureInterruptsStroke;
    for (const entry of tape.body) {
      if (entry.kind === 'input') {
        delete entry.stroke;
      }
    }
  }

  return tape;
}

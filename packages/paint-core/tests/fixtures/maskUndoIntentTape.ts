import { createBrushResources } from '@app-game/abr-paint/resources';
import { defaultBrush, type Brush, TILE_SIZE } from '../../src/brush';
import { defaultCamera } from '../../src/camera';
import { brushStrokeRenderer } from '../../src/composition/brushStrokeRenderer';
import type { BrushStrokeRenderer } from '../../src/composition/contracts';
import { symmetryFeature } from '../../src/composition/symmetryFeature';
import { roundBrush } from '../../src/composition/roundBrushEngine';
import { restoreFeatureData } from '../../src/composition/documentFeature';
import { createDocument, type PsdDocumentIdentity } from '../../src/document';
import { createIntentCapture } from '../../src/intentLog/capture';
import { createIntentClock } from '../../src/intentLog/clock';
import type { PaintIntentTape } from '../../src/intentLog/tape';
import { packMaskTile, MASK_TILE_PIXELS } from '../../src/layerMask';
import { maskPlane } from '../../src/gpu/maskPlane';
import { maskStrokeBrush } from '../../src/maskStroke';
import { snapshotDocument } from '../../src/storage';
import { compileStrokeContact, snapshotStrokeBrush } from '../../src/runtime/strokeExecutionPlan';
import { createRawProcessor } from '../../src/strokeProcessors';
import { withPrediction } from '../../src/strokePrediction';
import { documentHash, tileHash } from '../../src/tileHash';
import { packTile, TILE_BYTES } from '../../src/tilePixels';
import { maskUndoDocumentHash, maskUndoHistory, maskUndoPixelTileHash } from './maskUndoBaseline';

export { maskUndoDocumentHash, maskUndoHistory, maskUndoPixelTileHash };

/** Opaque red tile the mask-undo tape keeps after the mask stroke is undone. */
export function maskUndoPixelBytes() {
  const pixels = new Uint8Array(TILE_BYTES);
  for (let offset = 0; offset < pixels.length; offset += 4) {
    pixels.set([255, 0, 0, 255], offset);
  }
  return pixels;
}

/**
 * One mask tile with a single hidden pixel. Replay's renderer double commits this and undo drops it,
 * so the frozen document hash does not depend on it.
 */
export function maskUndoCoverageTile() {
  const coverage = new Uint8Array(MASK_TILE_PIXELS);
  coverage.fill(255);
  coverage[0] = 0;
  return packMaskTile(coverage);
}

const viewSize = { width: TILE_SIZE, height: TILE_SIZE };

/**
 * A v2 intent tape: a red layer, a new mask, one hide stroke, then undo of that stroke.
 * Layer ids are fixed. The stroke plan is compiled the same way the runtime compiles it.
 * Regenerate maskUndoIntentTape.json from the repository root with
 * `pnpm --dir packages/paint-core exec vitest run src/intentLog/goldenTape.test.ts -u`.
 * Review the tape diff and update intentional digest changes in maskUndoBaseline.ts.
 */
export async function maskUndoIntentTape(): Promise<{
  tape: PaintIntentTape;
  documentHash: string;
  pixelTileHash: string;
  history: typeof maskUndoHistory;
}> {
  let allocated = 0;
  const document = createDocument({
    allocateId: () => `00000000-0000-4000-8000-${String(++allocated).padStart(12, '0')}`,
    features: restoreFeatureData([symmetryFeature])
  });
  const camera = defaultCamera();
  document.commit([{ layerId: document.activeId, key: '0,0', before: undefined, after: packTile(maskUndoPixelBytes()) }]);
  document.replace(document.nodes, document.activeId, document.linearBlending(), maskUndoIdentity, false, document.features);

  const timeline = createIntentClock();
  const capture = createIntentCapture(timeline.clock, { generation: 1, seq: 1 }, 11);
  await capture.seal({
    snapshot: snapshotDocument(
      document.nodes, document.activeId, camera, document.features, document.linearBlending(), document.psdIdentity()
    ),
    read: async (tile) => {
      if (tile instanceof Uint8Array) {
        return tile;
      }
      throw new Error('The mask undo fixture keeps its tiles in memory.');
    },
    view: { camera, size: viewSize, dpr: 1 },
    revisions: { document: document.revision, layer: document.layerRevision },
    tools: undefined,
    controls: undefined,
    deviceLimits: { maxTextureDimension2D: 4096, maxTextureArrayLayers: 256 }
  });

  let seq = 1;
  const mark = async (message: Parameters<typeof capture.admit>[1], apply?: () => void) => {
    seq += 1;
    await timeline.advanceTo(seq * 1000);
    capture.admit(seq, message);
    capture.dispatch(seq);
    apply?.();
    capture.complete(seq);
  };

  await mark({ type: 'layer', action: { type: 'add-mask', id: document.activeId } }, () => {
    document.changeLayer({ type: 'add-mask', id: document.activeId });
  });
  const mask = document.activeMask;
  if (!mask) {
    throw new Error('The mask undo fixture did not add a mask.');
  }
  capture.allocateId(mask.id);
  await mark({ type: 'mask-paint', paint: 'hide' });

  const brush = maskUndoBrush();
  const painted = snapshotStrokeBrush(maskStrokeBrush(brush, mask, 0));
  const scope = createBrushResources().open();
  const compiled = compileStrokeContact({
    target: { type: 'mask', id: mask.id },
    documentRevision: document.revision,
    brush: painted,
    engineId: 'round',
    processorId: 'none',
    seed: 7,
    clip: undefined,
    brushLod: 0,
    adaptiveQuality: true,
    view: { ...camera },
    modifiers: undefined,
    features: { symmetry: document.features.symmetry }
  }, {
    layer: maskPlane(mask),
    historySource: undefined
  }, roundBrush.engine, withPrediction(createRawProcessor(), () => []), decoratedRenderer(painted, document.features.symmetry), () => undefined, scope);
  await mark({ type: 'begin', brush, samples: [{ x: 0.5, y: 0.5, pressure: 1, time: 1 }], seed: 7, lod: 0 }, () => {
    capture.stroke(seq, compiled.contact.plan);
  });
  compiled.contact.release();
  await mark({ type: 'end' });
  document.commit([{ layerId: mask.id, key: '0,0', before: undefined, after: maskUndoCoverageTile() }]);
  await mark({ type: 'undo' }, () => {
    document.undo();
  });
  capture.stop();

  const hash = await documentHash({
    nodes: document.nodes,
    activeId: document.activeId,
    maskTarget: document.activeTarget.type === 'mask',
    linearBlending: document.linearBlending(),
    features: document.features,
    version: 2
  }, async (tile) => {
    if (tile instanceof Uint8Array) {
      return tile;
    }
    throw new Error('The mask undo fixture keeps its tiles in memory.');
  });

  return {
    tape: await capture.exportTape(),
    documentHash: hash,
    pixelTileHash: tileHash(maskUndoPixelBytes()),
    history: readMaskUndoHistory(document)
  };
}

/** Captures both stacks and their visible states from a recorded or replayed document. */
export function readMaskUndoHistory(document: ReturnType<typeof createDocument>) {
  const stored = document.history();
  const state = document.state();
  return {
    canUndo: state.canUndo,
    canRedo: state.canRedo,
    undoIds: stored.undo.map(entry => entry.id),
    redoIds: stored.redo.map(entry => entry.id),
    states: state.historyStates.map(entry => ({ id: entry.id, label: entry.label }))
  };
}

/** Paint file identity with no clock and no random id, so the baseline digest stays fixed. */
const maskUndoIdentity: PsdDocumentIdentity = {
  creation: {
    originalDocumentId: 'xmp.did:00000000-0000-4000-8000-000000000001',
    instanceId: 'xmp.iid:00000000-0000-4000-8000-000000000001',
    when: '2026-01-01T00:00:00+00:00',
    creatorTool: 'Paint'
  },
  nextLayerId: 2,
  layers: {}
};

/** The same hard one-pixel brush the shared pixel tape uses, so the round solver stays `round`. */
function maskUndoBrush() {
  const defaults = defaultBrush();
  return {
    ...defaults,
    color: '#ffff00',
    size: 1,
    hardness: 1,
    flow: 1,
    pressureSize: false,
    stroke: { ...defaults.stroke, mode: 'none' as const }
  };
}

/** Symmetry is off, so this is the renderer the runtime wraps at contact. */
function decoratedRenderer(brush: Brush, symmetry: unknown): BrushStrokeRenderer {
  const plain: BrushStrokeRenderer = {
    supportsPaintRound: false,
    begin() {},
    async paint() {},
    preview() {},
    async finish() { return []; },
    cancel() {},
    async readCommittedPixel() { return new Uint8Array(); },
    mixerCommand() {},
    async loadMixerFromCanvas() {}
  };
  const wrapped = brushStrokeRenderer(plain);
  if (!symmetryFeature.decorateStroke) {
    return wrapped;
  }
  return symmetryFeature.decorateStroke({ data: symmetry, brush, renderer: wrapped });
}

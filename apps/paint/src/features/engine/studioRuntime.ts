import { createRibbonBrushSolver } from '@app-game/paint-core/gpu/solvers/ribbonBrushSolver';
import { layerThumbnailObserver } from '@app-game/paint-core/composition/layerThumbnailObserver';
import { createBrushResources } from '@app-game/abr-paint/resources';
import type { StorageFactory } from '@app-game/paint-core/composition/contracts';
import { createMemoryStorage } from '@app-game/paint-core/composition/memoryStorage';
import { createPaintRuntime } from '@app-game/paint-core/paintRuntime';
import type { PaintOutputEnvelope } from '@app-game/paint-core/protocol';
import { placeImageEdit } from '@app-game/paint-core/composition/placeImageEdit';
import { symmetryFeature } from '@app-game/paint-core/composition/symmetryFeature';
import { createDocument } from '@app-game/paint-core/document';
import { createPaintRenderer, type PaintRendererOptions } from '@app-game/paint-core/gpu/renderer';
import { createTileStore } from '@app-game/paint-core/tileStore';
import { fillEdit } from '../fill/fillEdit';
import { framesFeature } from '../frames/framesFeature';
import { gradientEdit } from '../gradient/gradientEdit';
import { localUndoEdit } from '../local-undo/localUndoEdit';
import { selectionEdit } from '../selection/selectionEdit';
import { transformEdit } from '../transform/transformEdit';
import { studioBrushRecipe } from './studioBrushes';

/**
 * Assembles Studio's paged drawing, browser storage, WebGPU renderer and editing tools. `postEnvelope` receives every
 * v1 output envelope for the transport; the transport supplies the canvas with `init` and receives `close` after a
 * graceful `dispose`. `onPresent` runs at GPU submission.
 */
export function createStudioRuntime(
  postEnvelope: (event: PaintOutputEnvelope) => void,
  close: () => void,
  onPresent?: PaintRendererOptions['onPresent']
) {
  return createPaintRuntime({ postEnvelope }, close, {
    document: ({ allocateId }) => createDocument({ paged: true, allocateId }),
    storage: studioStorage,
    renderer: (canvas, onLost, options) =>
      createPaintRenderer(canvas, onLost, {
        ...options,
        brushSolvers: { ribbon: createRibbonBrushSolver, ...options?.brushSolvers },
        shouldNotifyPresent: onPresent
          ? (target) => (target === canvas) ||
            (!!options?.onPresent && (options.shouldNotifyPresent?.(target) ?? true))
          : options?.shouldNotifyPresent,
        onPresent(target) {
          options?.onPresent?.(target);
          onPresent?.(target);
        }
      }),
    ...studioBrushRecipe,
    resources: createBrushResources,
    observers: [layerThumbnailObserver],
    features: [symmetryFeature, framesFeature],
    edits: [placeImageEdit, selectionEdit, fillEdit, gradientEdit, transformEdit, localUndoEdit]
  });
}

/** A live viewer's drawing (storage `live:…`) stays in memory; every other drawing is kept in IndexedDB. */
const liveViewerStorage = createMemoryStorage();
const studioStorage: StorageFactory = (name) =>
  name.startsWith('live:') ? liveViewerStorage(name) : createTileStore(name);

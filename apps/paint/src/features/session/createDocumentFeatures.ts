import { screenToWorld, type Point, type ViewSize } from '@app-game/paint-core/camera';
import { placeImageEdit } from '@app-game/paint-core/composition/placeImageEdit';
import { documentOperations } from '@app-game/paint-core/operations/document';
import type { PaintCommand } from '@app-game/paint-core/protocol';
import type { Accessor } from 'solid-js';
import type { PaintError } from '../../shared/errors';
import type { createBrushTools } from '../brush';
import type { createPaintCamera } from '../camera';
import { createDrawingFolder } from '../drawing-folder';
import type { PaintEngine } from '../engine';
import { createFrames, frameRegion } from '../frames';
import { createLayerFilter } from '../layers';
import { createLiveBroadcast, liveRelayUrl } from '../live';
import type { Selection } from '../selection';
import { createSymmetry } from '../symmetry';
import { createViewOptions } from '../view-options';
import type { EditGate } from './createEditGate';

/**
 * Document- and viewport-coupled feature controllers for one Paint session: paint symmetry, pixel/blending view
 * options, disk drawing-folder sync, artboard frames, in-view layer filtering, drag-and-drop image placement, and
 * live broadcast. Must be created within a Solid owner.
 */
export function createDocumentFeatures(options: {
  engine: Pick<
    PaintEngine,
    'canEdit' | 'isDrawing' | 'restored' | 'send' | 'folder' | 'state' | 'layersInRegions' | 'layersInView' | 'liveList' | 'liveRead'
  >;
  camera: Pick<ReturnType<typeof createPaintCamera>, 'camera' | 'current' | 'navigate'>;
  size: Accessor<ViewSize>;
  cursor: Accessor<Point | undefined>;
  selection: Pick<Selection, 'isBusy' | 'summary'>;
  tools: Pick<ReturnType<typeof createBrushTools>, 'brush'>;
  operate: EditGate['operate'];
  runEdit: EditGate['runEdit'];
  onError: (error: PaintError) => void;
}) {
  const { engine, camera, size, cursor, selection, tools } = options;

  /** Symmetry can change while the engine accepts commands and no selection edit is waiting. */
  const canUpdateSymmetry = () => engine.canEdit() && !selection.isBusy();

  const symmetry = createSymmetry({
    restored: () => engine.restored()?.features,
    canUpdate: canUpdateSymmetry,
    send: configureFeature
  });

  const viewOptions = createViewOptions({ ready: engine.canEdit, send: engine.send });

  const drawingFolder = createDrawingFolder({
    status: engine.folder,
    onError: options.onError
  });

  const frames = createFrames({
    restored: () => engine.restored()?.features,
    canUpdate: () => engine.canEdit() && !selection.isBusy(),
    send(command) {
      if (command.type === 'feature') {
        configureFeature(command);
      } else {
        engine.send(command);
      }
    },
    navigate: camera.navigate,
    camera: camera.camera,
    size,
    selection: () => boundsCorners(selection.summary().bounds) ?? []
  });

  const layerFilter = createLayerFilter({
    layers: () => engine.state().layers,
    activeId: () => engine.state().activeId,
    // In a frame, the layers with paint in it; otherwise those in view.
    inView: () => (frames.activeFrame() ? (engine.layersInRegions()[frameRegion] ?? []) : engine.layersInView()),
    camera: camera.camera
  });

  const live = createLiveBroadcast({
    url: liveRelayUrl(location, import.meta.env.DEV),
    list: engine.liveList,
    read: engine.liveRead,
    revision: () => engine.state().revision,
    camera: camera.camera,
    size,
    pointer: () => {
      const point = cursor();
      return point && { point: screenToWorld(point, camera.current(), size()), contact: engine.isDrawing() };
    },
    brushSize: () => tools.brush().size,
    ready: engine.canEdit
  });

  return {
    symmetry,
    viewOptions,
    drawingFolder,
    frames,
    layerFilter,
    placeImage,
    live,
    canUpdateSymmetry
  };

  /** Linked frames can restore their active state without a host dispatch. */
  function configureFeature({ feature, command }: Extract<PaintCommand, { type: 'feature' }>) {
    void options.operate({ id: documentOperations.feature.id, params: { feature, command } }, crypto.randomUUID());
  }

  /** Places an image as a named layer centered in the view, with a margin around large images. */
  function placeImage(file: File, requestId: string) {
    const name = file.name.replace(/\.[^.]+$/, '') || 'Image';
    const view = size();
    const current = camera.current();
    return options.runEdit(placeImageEdit.command({
      file, name,
      center: screenToWorld({ x: view.width / 2, y: view.height / 2 }, current, view),
      fit: { width: (view.width * 0.9) / current.zoom, height: (view.height * 0.9) / current.zoom }
    }), requestId);
  }
}

/** The view's axis-aligned bounding box in document pixels, for tools that cover the viewport (fill, gradient, selection). */
export function visibleAreaOf(
  current: Parameters<typeof screenToWorld>[1],
  view: Parameters<typeof screenToWorld>[2]
) {
  const corners = [
    { x: 0, y: 0 },
    { x: view.width, y: 0 },
    { x: 0, y: view.height },
    { x: view.width, y: view.height }
  ].map((corner) => screenToWorld(corner, current, view));
  const xs = corners.map(({ x }) => x);
  const ys = corners.map(({ y }) => y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

/** The corners of `bounds`, clockwise from the top-left, as points; `undefined` without bounds. */
export function boundsCorners(bounds: { left: number; top: number; right: number; bottom: number } | undefined) {
  return (
    bounds && [
      { x: bounds.left, y: bounds.top },
      { x: bounds.right, y: bounds.top },
      { x: bounds.right, y: bounds.bottom },
      { x: bounds.left, y: bounds.bottom }
    ]
  );
}

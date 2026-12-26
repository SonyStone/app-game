import type { Brush } from '@app-game/paint-core/brush';
import type { ViewSize, Point } from '@app-game/paint-core/camera';
import { documentOperations } from '@app-game/paint-core/operations/document';
import { modalEditPolicy, type ActiveModal, type ModalOperation } from '@app-game/paint-core/operations/modal';
import { latest, type Accessor } from 'solid-js';
import type { createBrushTools } from '../brush';
import type { createPaintCamera } from '../camera';
import {
  createCanvasInteractionRouter,
  type CanvasAction,
  type CanvasInput,
  type CanvasInteractionRoute
} from '../canvas';
import type { createDeveloperSettings } from '../developer';
import type { PaintEngine } from '../engine';
import type { LocalUndo } from '../local-undo';
import type { OperatorDispatcher, PaintOperatorSession } from '../operators';
import type { createPressureCalibration } from '../pressure-calibration';
import type { Selection, createSelectionGuard } from '../selection';
import type { Transform } from '../transform';
import type { DeviceGuards } from './createDeviceGuards';
import type { EditGate } from './createEditGate';
import type { SessionTools } from './createSessionTools';

/**
 * Builds the declarative canvas contact router for a Paint session.
 *
 * Priority rules (highest to lowest):
 * 1. `color-picker` — Armed eyedropper or Alt/Option on color-painting tools samples color even while transforming or
 *    over a hidden layer.
 * 2. `layer-picker` — The next contact after arming it chooses a layer by its paint, also from a hidden layer.
 * 3. `transform` — An active transform consumes non-touch contacts (dragging outside a warp moves it) so tool actions,
 *    Mixer loads and strokes cannot start mid-transform.
 * 4. `hidden-layer` — Non-Alt contacts of the brush, eraser, fill or gradient on a hidden layer, folder or
 *    adjustment show a refusal notice instead of silently dropping them.
 * 5. `mixer` — Mixer Brush Alt/Option or armed canvas-load samples paint into the reservoir. Color-painting tools
 *    never enable it, so it cannot shadow the color picker.
 * 6. `local-undo` — Active local-undo tool claims pen/mouse contacts for mask brushing, lassoing, or tapping ahead of
 *    the fallback paint brush.
 * 7. `fill` — Active fill tool claims non-Alt pen/mouse contacts for bucket fills.
 * 8. `gradient` — Active gradient tool claims non-Alt pen/mouse contacts for gradient drags.
 *
 * Unmatched contacts fall through in `attachInput` to selection gestures (when `lasso` is active), touch navigation,
 * or standard brush/eraser painting. Brush drag-adjustment (`adjust`) runs ahead of `canvasAction` inside `attachInput`.
 */
export function createSessionCanvasRouter(actions: {
  mixer: CanvasAction;
  colorPicker: CanvasAction;
  layerPicker: CanvasAction;
  transform: CanvasAction;
  hiddenLayer: CanvasAction;
  localUndo: CanvasAction;
  fill: CanvasAction;
  gradient: CanvasAction;
}, active: () => ReadonlySet<ActiveModal>) {
  const routes: readonly CanvasInteractionRoute<SessionCanvasRouteId>[] = [
    {
      id: 'color-picker',
      priority: 'Alt/Option or armed eyedropper picks color even while transforming or on a hidden layer',
      action: admitted(actions.colorPicker, { modal: 'sample' })
    },
    {
      id: 'layer-picker',
      priority: 'armed layer picker chooses the layer under the contact before the tool or its refusals act',
      action: admitted(actions.layerPicker, { modal: 'edit' })
    },
    {
      id: 'transform',
      priority: 'active transform consumes non-touch contacts before tool actions or strokes',
      action: admitted(actions.transform, { modal: 'transform-contact' })
    },
    {
      id: 'hidden-layer',
      priority: 'refuses non-Alt contacts of painting tools on a hidden layer, folder or adjustment before they start',
      action: admitted(actions.hiddenLayer, { modal: 'edit' })
    },
    {
      id: 'mixer',
      priority: 'Mixer Brush Alt/Option or armed canvas-load fills the reservoir when no transform or refusal applies',
      action: admitted(actions.mixer, { modal: 'edit' })
    },
    {
      id: 'local-undo',
      priority: 'local-undo brush/lasso/tap claims pen/mouse contacts before the fallback paint brush',
      action: admitted(actions.localUndo, { modal: 'edit' })
    },
    {
      id: 'fill',
      priority: 'bucket fill claims non-Alt pen/mouse contacts while the fill tool is active',
      action: admitted(actions.fill, { modal: 'edit' })
    },
    {
      id: 'gradient',
      priority: 'gradient drag claims non-Alt pen/mouse contacts while the gradient tool is active',
      action: admitted(actions.gradient, { modal: 'edit' })
    }
  ];

  return createCanvasInteractionRouter(routes);

  function admitted(action: CanvasAction, operation: ModalOperation): CanvasAction {
    return {
      ...action,
      enabled: (event) => modalEditPolicy(operation, active()).action === 'allow' && action.enabled(event)
    };
  }
}

/** Named canvas interaction routes handled by {@link createSessionCanvasRouter}. */
export type SessionCanvasRouteId =
  | 'color-picker'
  | 'layer-picker'
  | 'transform'
  | 'hidden-layer'
  | 'mixer'
  | 'local-undo'
  | 'fill'
  | 'gradient';

/**
 * Builds the `canvasInput` factory for `PaintStage` / `PaintCanvas`, applying developer latency switches, device
 * pressure calibration, the declarative interaction router, and default two-/three-finger undo/redo touch gestures.
 */
export function createCanvasInput(options: {
  camera: Pick<ReturnType<typeof createPaintCamera>, 'current' | 'navigate' | 'navigation'>;
  size: Accessor<ViewSize>;
  stage: Accessor<HTMLElement | undefined>;
  tools: Pick<ReturnType<typeof createBrushTools>, 'brush' | 'eraser' | 'tool'>;
  engine: Pick<PaintEngine, 'canEdit'>;
  selection: Pick<Selection, 'begin' | 'move' | 'end' | 'cancel'>;
  selectionGuard?: Pick<ReturnType<typeof createSelectionGuard>, 'observe'>;
  transform: Pick<Transform, 'canvasAction'>;
  localUndo: Pick<LocalUndo, 'canvasAction'>;
  toolset: Pick<
    SessionTools,
    'uploads' | 'colorPicker' | 'layerPicker' | 'hiddenLayer' | 'mixer' | 'fill' | 'gradient' | 'brushAdjust' | 'quickShape'
  >;
  guards: Pick<DeviceGuards, 'warmup' | 'inkTrail'>;
  developer: Pick<ReturnType<typeof createDeveloperSettings>, 'showPenCursor' | 'markRawReceived' | 'predictStrokes'>;
  pressureCalibration: Pick<ReturnType<typeof createPressureCalibration>, 'mapPressure'>;
  editGate: Pick<EditGate, 'edit' | 'active'>;
  touchHistory: (fingers: number) => void;
  setCursor: (point: Point | undefined) => void;
  /** Receives the color of every stroke that lays one down, at its first contact. */
  painted?: (color: string) => void;
  /** Receives the brush of every stroke, at its first contact. */
  begun?: (brush: Brush) => void;
}) {
  const {
    camera,
    size,
    stage,
    tools,
    engine,
    selection,
    selectionGuard,
    transform,
    localUndo,
    toolset,
    guards,
    developer,
    pressureCalibration,
    editGate,
    setCursor
  } = options;

  /**
   * The canvas input of this session for `PaintCanvas`, with the pen latency switches of Developer and the device's
   * pressure calibration applied. Two- and three-finger taps undo and redo unless `extra` replaces the touch gestures;
   * `extra.puckPicker` adds controls chosen around the navigation puck, and `extra.puck: false` leaves the puck out for
   * a variant that does not show one: the right button and a pen's side button are then free, and Space pans.
   * `extra.tapCloses` keeps a tap that puts a variant's menu away from painting.
   */
  return function canvasInput(
    extra: Pick<CanvasInput, 'touchGestures' | 'puckPicker' | 'tapCloses'> & { puck?: false } = {}
  ): CanvasInput {
    return {
      camera: camera.current,
      size,
      brush: tools.brush,
      eraser: tools.eraser,
      ready: () => engine.canEdit() && !editGate.active().has('selectionEdit') && !toolset.uploads.isBusy(),
      navigate: camera.navigate,
      send(command) {
        switch (command.type) {
          case 'begin':
          case 'samples':
          case 'end':
            if (command.type === 'begin' && command.brush.tool === 'brush') {
              options.painted?.(command.brush.color);
            }

            if (command.type === 'begin') {
              options.begun?.(command.brush);
            }

            selectionGuard?.observe(command);
            editGate.edit(command);
        }
      },
      cursor: setCursor,
      showPenCursor: developer.showPenCursor,
      rawUpdate: developer.markRawReceived,
      mapPressure: pressureCalibration.mapPressure,
      predict: developer.predictStrokes,
      hover: guards.warmup.hover,
      drawn: guards.inkTrail.drawn,
      withheld: guards.inkTrail.withheld,
      canvasAction: createSessionCanvasRouter({
        mixer: toolset.mixer.canvasAction,
        colorPicker: toolset.colorPicker.canvasAction,
        layerPicker: toolset.layerPicker.canvasAction,
        transform: transform.canvasAction,
        hiddenLayer: toolset.hiddenLayer.canvasAction,
        localUndo: localUndo.canvasAction,
        fill: toolset.fill.canvasAction,
        gradient: toolset.gradient.canvasAction
      }, editGate.active),
      adjust: toolset.brushAdjust.adjust,
      strokeHold: toolset.quickShape.strokeHold,
      touchGestures: extra.touchGestures ?? { tap: options.touchHistory },
      puck: extra.puck === false ? undefined : camera.navigation,
      puckPicker: extra.puckPicker,
      tapCloses: extra.tapCloses,
      // Overlays such as the transform box sit over the canvas; the puck opens over them too.
      puckSurface: stage,
      selection: {
        enabled: () => tools.tool() === 'lasso',
        begin: selection.begin,
        move: selection.move,
        end: selection.end,
        cancel: selection.cancel
      }
    };
  };
}

/** Runs a two- or three-finger history command after the modal gate admits it. */
export function createTouchHistory(
  engine: Pick<PaintEngine, 'state'>,
  editGate: Pick<EditGate, 'canTapHistory'>,
  operators: OperatorDispatcher<PaintOperatorSession>
) {
  const canTouchHistory = (fingers: number) => {
    const state = latest(engine.state);
    return (fingers === 2 && editGate.canTapHistory(2, state.canUndo)) ||
      (fingers === 3 && editGate.canTapHistory(3, state.canRedo));
  };
  const touchHistory = (fingers: number, onCommitted?: () => void) => {
    if (!canTouchHistory(fingers)) {
      return false;
    }

    const operator = fingers === 2 ? documentOperations.undo.id : documentOperations.redo.id;
    void Promise.resolve(operators.dispatch(operator, undefined, { source: 'touch' })).then((outcome) => {
      if (outcome.status === 'committed') {
        onCommitted?.();
      }
    });
    return true;
  };
  return { touchHistory, canTouchHistory };
}

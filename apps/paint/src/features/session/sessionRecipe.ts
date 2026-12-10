import { documentOperations } from '@app-game/paint-core/operations/document';
import { paintDebugEnabled } from '@app-game/paint-core/paintDebugEnabled';
import type { Point } from '@app-game/paint-core/camera';
import { errorMessage } from '@app-game/solid-gpu/errors';
import { createSignal, latest, onCleanup } from 'solid-js';
import { brushError, engineError, type PaintError } from '../../shared/errors';
import { clearAbrBrush } from '../abr';
import { clearRoundBrush, createBrushSettingsEditor, createBrushTools } from '../brush';
import { createBrushLibrary, createBrushStorage } from '../brush-library';
import { createPaintCamera, createViewSize } from '../camera';
import { createColorWheelSettings } from '../color-wheel';
import { createRecentColors } from '../color';
import { createCoolorusSettings } from '../coolorus-wheel';
import { capturePaintErrors, createPaintTrace, installPaintDebug, paintFrameBreadcrumbsEnabled } from '../debug';
import { createDeveloperSettings } from '../developer';
import { createPaintEngine } from '../engine';
import { arrivalStorageWaitMs } from '../fresh-tab';
import { createLayerThumbnails } from '../layer-thumbnails';
import { saveFile } from '../native-shell';
import {
  createOperatorDispatcher,
  createOperatorRegistry,
  createPaintOperators,
  createPaintShortcuts,
  type OperatorDispatcher,
  type PaintOperatorSession
} from '../operators';
import { createPerformanceMonitor } from '../performance';
import { createPenPressureProbe, createPressureCalibration } from '../pressure-calibration';
import { createPaintProperties } from '../properties';
import { radialLayout } from '../radial-menu';
import { createAutoRestore } from './createAutoRestore';
import { createCanvasInput } from './createCanvasInput';
import { createDeviceGuards } from './createDeviceGuards';
import { createDocumentFeatures, visibleAreaOf } from './createDocumentFeatures';
import { createEditGate } from './createEditGate';
import { createSessionOverlays } from './createSessionOverlays';
import { createSessionTools } from './createSessionTools';
import { createSessionWindows } from './createSessionWindows';
import { assembleFeatures, defineFeature, validateFeatures } from './defineFeature';

/** Host configuration shared by all variants of the Paint session. */
export type PaintSessionOptions = {
  /** The variant's open panel, recorded with input recordings; omitted when the variant has none. */
  panel?: () => string | undefined;
  /**
   * The saved drawing to open, `paint-studio` by default: the one every variant shares. A feature demo passes a
   * name of its own, so trying it never touches the user's drawing.
   */
  storageName?: string;
  /** The primary standalone editor may expose its dev/test bridge. */
  debugBridge?: boolean;
};

/** Constructs the controllers and binds the engine lifecycle before PaintStage can mount its canvas. */
export function assemblePaintFeatures(options: PaintSessionOptions) {
  return assembleFeatures(definePaintFeatures(options));
}

/** Describes the validated recipe in installation order, without initializing any owners. */
export function describePaintFeatures() {
  const features = definePaintFeatures({});
  validateFeatures(features);
  return features.map(({ id, provides, requires }) => ({ id, provides, requires }));
}

/** Session options enter the initializers through their declared dependencies. */
function definePaintFeatures(options: PaintSessionOptions) {
  return [
    defineFeature({
      id: 'host',
      provides: [
        'options', 'editor', 'setEditor', 'stage', 'setStage', 'canvas', 'setCanvas', 'error', 'setError', 'cursor',
        'setCursor'
      ],
      requires: [],
      init: () => ({ options, ...createHostRefs() })
    }),
    defineFeature({
      id: 'view-size',
      provides: ['size'],
      requires: ['stage'],
      init: ({ stage }) => ({ size: createViewSize(stage) })
    }),
    defineFeature({
      id: 'developer',
      provides: ['developer'],
      requires: [],
      init: () => ({ developer: createDeveloperSettings() })
    }),
    defineFeature({
      id: 'brush-storage',
      provides: ['brushStorage'],
      requires: ['setError'],
      init: ({ setError }) => ({ brushStorage: createBrushStorage({ onError: setError }) })
    }),
    defineFeature({
      id: 'brush-library',
      provides: ['library'],
      requires: ['brushStorage', 'setError'],
      init: ({ brushStorage, setError }) => ({
        library: createBrushLibrary({ storage: brushStorage, onError: setError })
      })
    }),
    defineFeature({
      id: 'brush-tools',
      provides: ['tools'],
      requires: ['library', 'brushStorage', 'setError'],
      init({ library, brushStorage, setError }) {
        const tools = createBrushTools({
          library,
          onError: (message) => setError(brushError('restore', message)),
          storage: brushStorage,
          clear: (brush) => (brush.engine?.id === 'abr' ? clearAbrBrush(brush) : clearRoundBrush(brush))
        });
        return { tools };
      }
    }),
    defineFeature({
      id: 'layer-thumbnails',
      provides: ['layerThumbnails'],
      requires: [],
      init: () => ({ layerThumbnails: createLayerThumbnails() })
    }),
    defineFeature({
      id: 'trace',
      provides: ['trace'],
      requires: ['options'],
      init({ options }) {
        const trace = paintDebugEnabled && options.debugBridge ? createPaintTrace(500, import.meta.env.DEV) : undefined;
        if (import.meta.env.DEV && trace) {
          onCleanup(capturePaintErrors(window, trace.recordPageError));
        }

        return { trace };
      }
    }),
    defineFeature({
      id: 'engine',
      provides: ['engine'],
      requires: ['developer', 'setError', 'trace', 'layerThumbnails', 'options'],
      init({ developer, setError, trace, layerThumbnails, options }) {
        const engine = createPaintEngine({
          settings: developer,
          onError: setError,
          framesEnabled: () =>
            developer.performanceMonitor() || (import.meta.env.DEV && !!trace && paintFrameBreadcrumbsEnabled()),
          observers: [layerThumbnails.observer],
          debug: trace?.observer,
          storageName: options.storageName,
          storageWaitMs: arrivalStorageWaitMs(),
          save: (blob, name) =>
            void saveFile(blob, name).catch((cause: unknown) =>
              setError(engineError('failed', `${name} could not be saved: ${errorMessage(cause)}`, cause))
            )
        });
        return { engine };
      }
    }),
    defineFeature({
      id: 'brush-settings',
      provides: ['brushSettings'],
      requires: ['tools', 'library', 'engine'],
      init: ({ tools, library, engine }) => ({
        brushSettings: createBrushSettingsEditor({ tools, brush: tools.brush, library, engine })
      })
    }),
    defineFeature({
      id: 'performance',
      provides: ['monitor'],
      requires: ['developer', 'engine', 'size'],
      init({ developer, engine, size }) {
        const monitor = createPerformanceMonitor({ enabled: developer.performanceMonitor, label: engine.mode, size });
        engine.events.on('frame', monitor.record);
        return { monitor };
      }
    }),
    defineFeature({
      id: 'camera',
      provides: ['camera', 'visibleArea'],
      requires: ['engine', 'size', 'canvas'],
      init({ engine, size, canvas }) {
        const camera = createPaintCamera({
          restored: () => engine.restored()?.camera,
          size,
          ready: engine.canEdit,
          send: engine.send,
          bounds: () => canvas()?.getBoundingClientRect(),
          puck: { size: radialLayout.puck, reach: radialLayout.reach }
        });

        const visibleArea = () => visibleAreaOf(camera.current(), size());
        return { camera, visibleArea };
      }
    }),
    defineFeature({
      id: 'overlays',
      provides: ['selection', 'transform', 'localUndo', 'canStartEdit', 'finishes', 'activeModals'],
      requires: ['engine', 'camera', 'size', 'cursor', 'tools', 'visibleArea', 'setError'],
      init({ engine, tools, setError, ...view }) {
        const overlays = createSessionOverlays({ ...view, engine, tool: tools.tool, onError: setError });
        engine.events.on('selection', overlays.selection.receive);
        return overlays;
      }
    }),
    defineFeature({
      id: 'colors',
      provides: ['colorWheel', 'recentColors', 'coolorus'],
      requires: [],
      init() {
        return {
          colorWheel: createColorWheelSettings(),
          recentColors: createRecentColors(),
          coolorus: createCoolorusSettings()
        };
      }
    }),
    defineFeature({
      id: 'windows',
      provides: ['windows'],
      requires: [],
      init: () => ({ windows: createSessionWindows() })
    }),
    defineFeature({
      id: 'pressure',
      provides: ['pressureCalibration', 'penPressure'],
      requires: [],
      init: () => ({ pressureCalibration: createPressureCalibration(), penPressure: createPenPressureProbe() })
    }),
    defineFeature({
      id: 'device-guards',
      provides: ['guards'],
      requires: [
        'editor', 'canvas', 'engine', 'tools', 'camera', 'transform', 'localUndo', 'selection', 'developer',
        'pressureCalibration', 'error', 'setError', 'options'
      ],
      init({ setError, options, ...owners }) {
        return { guards: createDeviceGuards({ ...owners, onError: setError, panel: () => options.panel?.() }) };
      }
    }),
    defineFeature({
      id: 'edit-gate',
      provides: ['editGate'],
      requires: ['engine', 'selection', 'transform', 'localUndo', 'guards', 'finishes', 'activeModals'],
      init: ({ guards, transform, localUndo, activeModals, ...owners }) => ({
        editGate: createEditGate({
          ...owners,
          transform: { cancel: transform.cancelAndWait },
          localUndo: { cancel: localUndo.cancelAndWait },
          active: activeModals,
          recorder: guards.recorder
        })
      })
    }),
    defineFeature({
      id: 'renderer-recovery',
      provides: ['restoreRenderer'],
      requires: ['setError', 'editGate', 'error'],
      init({ setError, editGate, error }) {
        /** Clears the failure and restarts the renderer, which repeats the ready handshake and the preset upload. */
        const restoreRenderer = () => {
          setError(undefined);
          editGate.edit({ type: 'recover' });
        };
        createAutoRestore({ error, restore: restoreRenderer });
        return { restoreRenderer };
      }
    }),
    defineFeature({
      id: 'toolset',
      provides: ['toolset'],
      requires: [
        'engine', 'camera', 'size', 'cursor', 'visibleArea', 'selection', 'transform', 'localUndo', 'windows',
        'library', 'tools', 'editGate', 'canStartEdit', 'setError'
      ],
      init({ engine, editGate, setError, ...owners }) {
        const toolset = createSessionTools({ ...owners, engine, edit: editGate.edit, runEdit: editGate.runEdit, onError: setError });
        engine.onPrepare(toolset.uploads.restore);
        return { toolset };
      }
    }),
    defineFeature({
      id: 'document',
      provides: ['documentFeatures'],
      requires: [
        'engine', 'camera', 'size', 'cursor', 'selection', 'tools', 'editGate', 'setError'
      ],
      init: ({ editGate, setError, ...owners }) => ({
        documentFeatures: createDocumentFeatures({
          ...owners, operate: editGate.operate, runEdit: editGate.runEdit, onError: setError
        })
      })
    }),
    defineFeature({
      id: 'property-owners',
      provides: ['propertyOwners'],
      requires: ['tools', 'camera', 'documentFeatures', 'brushSettings', 'guards'],
      init({ tools, camera, documentFeatures, brushSettings, guards }) {
        const { symmetry, canUpdateSymmetry } = documentFeatures;
        return {
          propertyOwners: { tools, camera, symmetry, canUpdateSymmetry, brushSettings, fullscreen: guards.fullscreen }
        };
      }
    }),
    defineFeature({
      id: 'properties',
      provides: ['properties'],
      requires: ['propertyOwners', 'engine'],
      init: ({ propertyOwners, engine }) => ({ properties: createPaintProperties(propertyOwners, engine) })
    }),
    defineFeature({
      id: 'operators',
      provides: ['operators'],
      requires: [
        'editGate', 'toolset', 'documentFeatures', 'propertyOwners', 'engine', 'selection', 'transform',
        'localUndo', 'guards', 'recentColors', 'windows', 'pressureCalibration', 'developer', 'library', 'setError'
      ],
      init({ editGate, toolset, documentFeatures, propertyOwners, engine, guards, setError, ...owners }) {
        const context: PaintOperatorSession = {
          ...owners,
          ...editGate,
          ...toolset,
          ...documentFeatures,
          ...propertyOwners,
          engine,
          ready: engine.ready,
          tool: propertyOwners.tools.tool,
          fullscreen: guards.fullscreen
        };
        const operators = createOperatorDispatcher(context, createOperatorRegistry(createPaintOperators()), {
          activeModals: editGate.active,
          cancelSelectionGesture: owners.selection.cancel,
          onError: (cause) => setError(engineError('failed', errorMessage(cause), cause))
        });
        operators.observe(({ id, source, outcome }) => {
          if (id === documentOperations.import.id && outcome.status === 'rolled-back') {
            setError(engineError('failed', outcome.reason));
          }

          if (id === 'brush.importFile' && outcome.status === 'committed' &&
            isBrushImportReport(outcome.value) && outcome.value.rejected.length) {
            setError(brushError('restore', outcome.value.rejected.join('\n')));
          }

          if (source === 'part' && outcome.status === 'refused' && outcome.code === 'missing-target') {
            setError(engineError('failed', outcome.reason));
          }
        });
        return { operators };
      }
    }),
    defineFeature({
      id: 'canvas-input',
      provides: ['canvasInput', 'touchHistory', 'canTouchHistory'],
      requires: [
        'camera', 'size', 'stage', 'tools', 'engine', 'selection', 'transform', 'localUndo', 'toolset', 'guards',
        'developer', 'pressureCalibration', 'editGate', 'operators', 'setCursor'
      ],
      init({ editGate, operators, ...owners }) {
        const canTouchHistory = (fingers: number) => {
          const state = latest(owners.engine.state);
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
        return { canvasInput: createCanvasInput({ ...owners, editGate, touchHistory }), touchHistory, canTouchHistory };
      }
    }),
    defineFeature({
      id: 'debug',
      provides: [],
      requires: ['trace', 'engine', 'canvas', 'error', 'size', 'tools', 'camera', 'library', 'operators', 'properties', 'selection'],
      init({ trace, engine, canvas, error, size, tools, camera, library, operators, properties, selection }) {
        if (trace) {
          operators.observe(trace.recordOperator);
        }

        if (paintDebugEnabled && trace) {
          installPaintDebug(trace, {
            engine,
            canvas,
            error,
            hasClipboard: selection.hasClipboard,
            size,
            tool: tools.tool,
            camera: camera.current,
            brush: () => {
              const id = tools.preset();
              const { size: brushSize, color } = tools.brush();
              return { id, name: library.find(id)?.name, size: brushSize, color };
            },
            operators,
            properties
          });
        }
      }
    }),
    defineFeature({
      id: 'shortcuts',
      provides: ['createShortcuts'],
      requires: ['guards', 'operators'],
      init({ guards, operators }) {
        return {
          createShortcuts(variant) {
            const back = () => {
              if (variant.closePanel()) {
                return true;
              }

              variant.openMenu?.();
              return variant.openMenu !== undefined;
            };
            guards.nativeShell.onBack(back);
            guards.setPageBack(back);
            createPaintShortcuts({ closePanel: variant.closePanel, operators });
          }
        };
      }
    })
  ];
}

function isBrushImportReport(value: unknown): value is { rejected: string[] } {
  return typeof value === 'object' && value !== null && 'rejected' in value &&
    Array.isArray(value.rejected) && value.rejected.every((message) => typeof message === 'string');
}

/** Values that depend on host elements or are shared between input, error reporting, and the UI. */
function createHostRefs() {
  const [editor, setEditor] = createSignal<HTMLElement>();
  const [stage, setStage] = createSignal<HTMLElement>();
  const [canvas, setCanvas] = createSignal<HTMLCanvasElement>();
  const [error, setError] = createSignal<PaintError>();
  const [cursor, setCursor] = createSignal<Point>();

  return { editor, setEditor, stage, setStage, canvas, setCanvas, error, setError, cursor, setCursor };
}

/** Value types a recipe can provide. Each initializer receives only the keys it declares. */
export type SessionOwners = ReturnType<typeof createHostRefs> & ReturnType<typeof createSessionOverlays> & {
  options: PaintSessionOptions;
  size: ReturnType<typeof createViewSize>;
  developer: ReturnType<typeof createDeveloperSettings>;
  brushStorage: ReturnType<typeof createBrushStorage>;
  library: ReturnType<typeof createBrushLibrary>;
  tools: ReturnType<typeof createBrushTools>;
  brushSettings: ReturnType<typeof createBrushSettingsEditor>;
  layerThumbnails: ReturnType<typeof createLayerThumbnails>;
  trace: ReturnType<typeof createPaintTrace> | undefined;
  engine: ReturnType<typeof createPaintEngine>;
  monitor: ReturnType<typeof createPerformanceMonitor>;
  camera: ReturnType<typeof createPaintCamera>;
  colorWheel: ReturnType<typeof createColorWheelSettings>;
  recentColors: ReturnType<typeof createRecentColors>;
  coolorus: ReturnType<typeof createCoolorusSettings>;
  windows: ReturnType<typeof createSessionWindows>;
  pressureCalibration: ReturnType<typeof createPressureCalibration>;
  penPressure: ReturnType<typeof createPenPressureProbe>;
  guards: ReturnType<typeof createDeviceGuards>;
  editGate: ReturnType<typeof createEditGate>;
  toolset: ReturnType<typeof createSessionTools>;
  documentFeatures: ReturnType<typeof createDocumentFeatures>;
  canvasInput: ReturnType<typeof createCanvasInput>;
  touchHistory: (fingers: number, onCommitted?: () => void) => boolean;
  canTouchHistory: (fingers: number) => boolean;
  visibleArea: () => ReturnType<typeof visibleAreaOf>;
  restoreRenderer: () => void;
  propertyOwners: Pick<SessionOwners, 'tools' | 'camera' | 'brushSettings'> &
    Pick<SessionOwners['documentFeatures'], 'symmetry' | 'canUpdateSymmetry'> & {
      fullscreen: SessionOwners['guards']['fullscreen'];
    };
  properties: ReturnType<typeof createPaintProperties>;
  operators: OperatorDispatcher<PaintOperatorSession>;
  /** Installs shortcuts and binds browser and native Back for the calling variant. */
  createShortcuts: (variant: {
    /** Returns true when Escape or Back closed an open panel or popover. */
    closePanel: () => boolean;
    /** Called when Back finds no open panel. Omit to let the Android shell offer to exit. */
    openMenu?: () => void;
  }) => void;
};

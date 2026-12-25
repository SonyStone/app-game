import type { PaintSession } from './createPaintSession';

/** Lists the capabilities of an open drawing without opening a drawing or creating a Solid owner. */
export function describePaintFeatures() {
  return [
    {
      id: 'host',
      provides: [
        'setEditor', 'setStage', 'stage', 'setCanvas', 'canvas', 'error', 'setError', 'developer', 'size',
        'monitor', 'fullscreen', 'recorder', 'palmSettings', 'penHover', 'palm', 'freshTab', 'nativeShell',
        'windows', 'pressureCalibration', 'penPressure', 'restoreRenderer'
      ]
    },
    {
      id: 'document',
      provides: [
        'engine', 'connectCanvas', 'takeOverDrawing', 'retryDrawing', 'ready', 'setWorkerEnabled',
        'layerThumbnails', 'symmetry', 'canUpdateSymmetry', 'viewOptions', 'drawingFolder', 'frames',
        'layerFilter', 'live', 'images', 'pictures', 'hiddenLayer'
      ]
    },
    {
      id: 'tools',
      provides: [
        'library', 'brushTools', 'settings', 'current', 'tool', 'loaded', 'uploads', 'presets', 'recentPresets',
        'brushAdjust', 'colorWheel', 'recentColors', 'coolorus', 'mixer', 'colorPicker', 'layerPicker', 'fill', 'gradient',
        'quickShape', 'rememberTools', 'canChangeBrush', 'paintsWithBrush', 'supportsSymmetry', 'masksWithBrush',
        'selectionTool', 'chooseTool', 'choosePreset', 'usePreset', 'toggleTool', 'setColor', 'loadColor'
      ]
    },
    {
      id: 'canvas',
      provides: [
        'camera', 'cursor', 'blockCursor', 'cursorSize', 'selection', 'selectionGuard', 'transform', 'localUndo', 'input',
        'canTouchHistory', 'touchHistory', 'chooseLocalUndo', 'toggleTransform', 'visibleArea', 'boundsCorners'
      ]
    },
    {
      id: 'commands',
      provides: [
        'properties', 'operators', 'createShortcuts', 'borrowTool', 'undo', 'redo', 'brushStudio'
      ]
    },
  ] satisfies { [Id in keyof PaintSession]: {
    id: Id;
    provides: (keyof PaintSession[Id])[];
  } }[keyof PaintSession][];
}

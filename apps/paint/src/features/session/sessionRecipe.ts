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
      ],
      requires: []
    },
    {
      id: 'document',
      provides: [
        'engine', 'connectCanvas', 'takeOverDrawing', 'retryDrawing', 'ready', 'setWorkerEnabled',
        'layerThumbnails', 'symmetry', 'canUpdateSymmetry', 'viewOptions', 'drawingFolder', 'frames',
        'layerFilter', 'live', 'images', 'hiddenLayer'
      ],
      requires: ['size']
    },
    {
      id: 'brush',
      provides: [
        'library', 'tools', 'settings', 'current', 'tool', 'loaded', 'uploads', 'presets', 'recentPresets',
        'brushAdjust', 'colorWheel', 'recentColors', 'coolorus', 'mixer', 'colorPicker', 'fill', 'gradient',
        'quickShape', 'rememberTools', 'canChangeBrush', 'paintsWithBrush', 'supportsSymmetry', 'masksWithBrush',
        'selectionTool', 'chooseTool', 'choosePreset', 'usePreset', 'toggleTool', 'setColor', 'loadColor'
      ],
      requires: ['ready']
    },
    {
      id: 'canvas',
      provides: [
        'camera', 'cursor', 'blockCursor', 'cursorSize', 'selection', 'transform', 'localUndo', 'input',
        'canTouchHistory', 'touchHistory', 'chooseLocalUndo', 'toggleTransform', 'visibleArea', 'boundsCorners'
      ],
      requires: ['size', 'tools', 'engine']
    },
    {
      id: 'commands',
      provides: [
        'properties', 'operators', 'createShortcuts', 'undo', 'redo'
      ],
      requires: ['tools', 'engine', 'selection']
    },
  ] satisfies { [Id in keyof PaintSession]: {
    id: Id;
    provides: (keyof PaintSession[Id])[];
    requires: string[];
  } }[keyof PaintSession][];
}

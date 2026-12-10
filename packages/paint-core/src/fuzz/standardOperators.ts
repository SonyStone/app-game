import type { GremlinOperatorSpec } from '../operations/documentOperations';

const opacitySamples = [0, 0.1, 0.25, 0.33, 0.5, 0.66, 0.75, 0.9, 1].map((opacity) => ({ opacity }));
const blendSamples = ['normal', 'multiply', 'screen', 'overlay'].map((blend) => ({ blend }));

/** Fuzz inputs for operators implemented by the editor and the headless runtime fixture. */
export const standardGremlinOperators = {
  'tool.choose': { weight: 3, samples: ['brush', 'eraser', 'lasso'].map((tool) => ({ tool })) },
  'tool.toggle': { weight: 2, samples: ['eraser', 'lasso'].map((tool) => ({ tool })) },
  'history.undo': { weight: 4, history: 'undo' },
  'history.redo': { weight: 3, history: 'redo' },
  'layer.add': { weight: 4, adds: 'layer' },
  'layer.addGroup': { weight: 2, adds: 'group' },
  'layer.duplicate': { weight: 2, adds: 'layer' },
  'layer.delete': { weight: 3 },
  'layer.mergeDown': { weight: 3 },
  'layer.moveUp': { weight: 2 },
  'layer.moveDown': { weight: 2 },
  'layer.toggleAlphaLock': { weight: 2 },
  'layer.toggleClip': { weight: 2 },
  'layer.select': { weight: 3, targetLayer: true },
  'layer.setVisibility': { weight: 3, samples: [{ visible: true }, { visible: true }, { visible: true }, { visible: false }] },
  'layer.setOpacity': { weight: 3, samples: opacitySamples },
  'layer.setBlend': { weight: 3, samples: blendSamples, groupSamples: [{ blend: 'pass-through' }, ...blendSamples] },
  'layer.addMask': { weight: 3, mask: 'missing' },
  'layer.deleteMask': { weight: 2, mask: 'present' },
  'layer.applyMask': { weight: 2, mask: 'raster' },
  'layer.setMaskOverlay': { weight: 1, mask: 'present', samples: [{ enabled: true }, { enabled: false }] },
  'layer.setMaskPaint': { weight: 2, mask: 'present', samples: [{ paint: 'reveal' }, { paint: 'hide' }] },
  'layer.toggleLinearBlending': { weight: 1 },
  'brush.setSize': { weight: 2, samples: [1, 4, 14, 28, 56, 96].map((size) => ({ size })) },
  'brush.scaleSize': { weight: 1, samples: [0.6, 0.8, 1.25, 1.5].map((factor) => ({ factor })) },
  'brush.setOpacity': { weight: 2, samples: opacitySamples },
  'color.set': { weight: 2, samples: ['#1f2937', '#d9480f', '#2b8a3e', '#1971c2', '#e8590c', '#ffffff'].map((color) => ({ color })) },
  'color.swap': { weight: 1 },
  'color.reset': { weight: 1 },
  'camera.zoomBy': { weight: 1, samples: [0.8, 0.9, 1.15, 1.3].map((factor) => ({ factor })) },
  'camera.resetZoom': { weight: 1 },
  'camera.toggleMirror': { weight: 1 },
  'camera.reset': { weight: 1 },
  'symmetry.toggle': { weight: 1 },
  'symmetry.setMode': { weight: 1, samples: ['off', 'vertical', 'horizontal', 'dual', 'radial'].map((mode) => ({ mode })) }
} as const satisfies Record<string, GremlinOperatorSpec>;

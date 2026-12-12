import { standardGremlinOperators } from '@app-game/paint-core/fuzz/standardOperators';
import { z } from 'zod';
import type { createPaintCamera } from '../camera';
import { defineLocalOperator, type AnyOperator } from './defineOperator';

/** Dependencies of the camera commands, shared by editor and catalogue hosts. */
export type CameraOperatorContext = {
  camera: Pick<ReturnType<typeof createPaintCamera>,
    'zoomBy' | 'resetZoom' | 'resetRotation' | 'toggleMirror' | 'reset' | 'present'> & {
    navigate: (...args: Parameters<ReturnType<typeof createPaintCamera>['navigate']>) => void;
  };
};

/** Defines the camera commands in registry order. */
export function createCameraOperators(): readonly AnyOperator<CameraOperatorContext>[] {
  const localOperator = defineLocalOperator<CameraOperatorContext>();

  return [
    // Camera
    localOperator({
      id: 'camera.navigate',
      label: 'Navigate canvas',
      description: 'Sets the canvas center, rotation, zoom, and mirror state.',
      scope: 'view',
      params: z.object({ x: z.number(), y: z.number(), angle: z.number(), zoom: z.number().positive(), mirrored: z.boolean() }),
      run: (s, params) => s.camera.navigate(params)
    }),
    localOperator({
      id: 'camera.present',
      label: 'Refresh canvas',
      scope: 'view',
      run: (s) => s.camera.present()
    }),
    localOperator({
      id: 'camera.zoomBy',
      gremlin: standardGremlinOperators['camera.zoomBy'],
      scope: 'view',
      modal: 'view',
      label: 'Zoom canvas',
      category: 'camera',
      description: 'Zooms around the viewport center by `factor`.',
      params: z.object({ factor: z.number().positive() }),
      run: (s, { factor }) => s.camera.zoomBy(factor)
    }),
    localOperator({
      id: 'camera.resetZoom',
      gremlin: standardGremlinOperators['camera.resetZoom'],
      scope: 'view',
      modal: 'view',
      label: 'Reset zoom',
      category: 'camera',
      description: 'Resets the canvas zoom to 100% around the viewport center.',
      run: (s) => s.camera.resetZoom()
    }),
    localOperator({
      id: 'camera.resetRotation',
      scope: 'view',
      modal: 'view',
      label: 'Reset rotation',
      category: 'camera',
      description: 'Resets the canvas rotation to 0 degrees.',
      run: (s) => s.camera.resetRotation()
    }),
    localOperator({
      id: 'camera.toggleMirror',
      gremlin: standardGremlinOperators['camera.toggleMirror'],
      scope: 'view',
      modal: 'view',
      label: 'Mirror canvas view',
      category: 'camera',
      description: 'Toggles horizontal mirroring of the canvas view.',
      run: (s) => s.camera.toggleMirror()
    }),
    localOperator({
      id: 'camera.reset',
      gremlin: standardGremlinOperators['camera.reset'],
      scope: 'view',
      modal: 'view',
      label: 'Reset view',
      category: 'camera',
      description: 'Returns the canvas to the origin at 100% zoom, unrotated and unmirrored.',
      run: (s) => s.camera.reset()
    })
  ];
}

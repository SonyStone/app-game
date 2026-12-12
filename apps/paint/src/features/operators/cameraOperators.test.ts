import { expect, it, vi } from 'vitest';
import { createCameraOperators, type CameraOperatorContext } from './cameraOperators';
import { createOperatorDispatcher, createOperatorRegistry } from './createOperatorRegistry';

it('validates and dispatches camera commands with only a camera attached', async () => {
  const camera: CameraOperatorContext['camera'] = {
    zoomBy: vi.fn(),
    resetZoom: vi.fn(),
    resetRotation: vi.fn(),
    toggleMirror: vi.fn(),
    reset: vi.fn(),
    present: vi.fn(),
    navigate: vi.fn()
  };
  const registry = createOperatorRegistry(createCameraOperators());
  const commands = createOperatorDispatcher({ camera }, registry);

  await commands.dispatch('camera.zoomBy', { factor: 0 });
  expect(camera.zoomBy).not.toHaveBeenCalled();

  await commands.dispatch('camera.zoomBy', { factor: 1.5 });
  expect(camera.zoomBy).toHaveBeenCalledExactlyOnceWith(1.5);
});

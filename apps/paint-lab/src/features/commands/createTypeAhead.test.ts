// @vitest-environment jsdom
import type { PaintSession } from '@app-game/paint/features/session';
import { createRoot, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createTypeAhead } from './createTypeAhead';

const disposers: (() => void)[] = [];

afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
});

it('lets an Escape pressed right after a shortcut key, in the same task, take back what the key did', () => {
  const restoreTools = vi.fn(async () => {});
  const session = {
    brush: { library: { loadAll: async () => {} }, rememberTools: () => restoreTools },
    canvas: { camera: { current: () => undefined, navigate: () => {} } }
  } as unknown as PaintSession;
  const typeAhead = createRoot((dispose) => {
    disposers.push(dispose);
    return createTypeAhead({
      session,
      run: async () => [],
      context: () => ({ presets: [], layers: [], layerDetails: [], activeLayer: 1, mixer: false, playground: false }),
      colors: () => []
    });
  });
  flush();

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', code: 'KeyB' }));
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', cancelable: true }));
  flush();

  expect(typeAhead.strip()).toBeUndefined();
  expect(restoreTools).toHaveBeenCalledOnce();
});

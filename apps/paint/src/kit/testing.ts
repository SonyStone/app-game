import { vi, type Mock } from 'vitest';
import type { EngineHandlers, EngineInit, ExecutionMode } from '../features/engine';

/**
 * Vitest adapter for Paint Lab (`@app-game/paint/kit/testing`), loaded as a Lab setup file. jsdom has no WebGPU or
 * OffscreenCanvas, so importing this module replaces the engine transport with {@link openedTransports} fakes for every
 * Lab test; Lab tests then read the fakes, the settings keys and the color measures their assertions use from here.
 */
export { labDistance, tone } from '../features/color';
export { settingsKeys, settingsStorageName } from '../shared/settings/settingsStore';

/** One fake engine transport: what the session opened it with, and spies for the commands it posts. */
export type FakePaintTransport = {
  mode: ExecutionMode;
  canvas: HTMLCanvasElement;
  init: EngineInit;
  /** Call these to answer the session as the engine would. */
  handlers: EngineHandlers;
  /** Accepts every command; inspect `post.mock.calls` for what the session sent. */
  post: Mock;
  close: Mock;
};

/**
 * Every fake transport opened since the test last cleared the list, oldest first. Tests clear it themselves
 * (`openedTransports.length = 0`) before mounting a session.
 */
export const openedTransports: FakePaintTransport[] = [];

// `createPaintEngine` imports the transport internally, so only mocking its module reaches that import.
vi.mock('../features/engine/openPaintTransport', async () => {
  const { ok } = await import('neverthrow');

  return {
    openPaintTransport: (
      mode: ExecutionMode,
      canvas: HTMLCanvasElement,
      init: EngineInit,
      handlers: EngineHandlers
    ) => {
      const transport = { mode, canvas, init, handlers, post: vi.fn(() => ok()), close: vi.fn() };
      openedTransports.push(transport);
      return ok(transport);
    }
  };
});

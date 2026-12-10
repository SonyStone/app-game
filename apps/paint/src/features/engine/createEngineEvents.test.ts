// @vitest-environment jsdom
import { defaultCamera } from '@app-game/paint-core/camera';
import { emptySummary } from '@app-game/paint-core/selectionMask';
import { createDocument } from '@app-game/paint-core/document';
import type { StateEvent, TelemetryEvent } from '@app-game/paint-core/protocol';
import { createMemo, createRoot, flush, untrack } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createEngineEvents } from './createEngineEvents';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
});

it('tracks transactions without telemetry or a document revision change', () => {
  const { events, receive } = setup();
  const state: StateEvent = {
    type: 'state',
    document: createDocument().state(),
    camera: defaultCamera(),
    saved: true,
    saveState: 'saved'
  };
  receive(state);
  flush();
  expect(events.state()).toBe(state.document);

  const transaction = { opId: 5, kind: 'stroke' } as const;
  receive({ ...state, document: { ...state.document }, transaction });
  flush();
  expect(events.telemetryEnabled()).toBe(false);
  expect(events.state()).toBe(state.document);
  expect(events.transaction()).toBe(transaction);

  receive({ ...state, transaction: { ...transaction } });
  flush();
  expect(events.transaction()).toBe(transaction);
  receive(state);
  flush();
  expect(events.transaction()).toBeUndefined();
});

it('reads same-turn reports by reference and coalesces equal document revisions', () => {
  const { events, receive } = setup();
  const document = createDocument().state();
  const features = { example: { value: true } };
  const state: StateEvent = {
    type: 'state', document, features, camera: defaultCamera(), saved: true, saveState: 'saved'
  };
  receive(state);
  receive({ ...state, document: { ...document }, features: {}, saved: false, saveState: 'saving' });
  expect(events.state()).toBe(document);
  expect(events.features()).toBe(features);
  expect(events.saveState()).toBe('saving');
  createRoot((stop) => {
    try {
      const readOnce = createMemo(() => untrack(events.features));
      expect(readOnce()).toBe(features);
    } finally {
      stop();
    }
  });

  const restored = { example: { value: false } };
  receive({ type: 'restored', camera: state.camera, features: restored });
  expect(events.features()).toBe(restored);
  flush();
  expect(events.state()).toBe(document);
  expect(events.features()).toBe(restored);
});

it('restores the first state of a replacement even when its document has the same revision', () => {
  const { events, receive, lifecycle } = setup();
  const state: StateEvent = {
    type: 'state',
    document: createDocument().state(),
    camera: defaultCamera(),
    saved: true,
    saveState: 'saved',
    missingTiles: 4,
    transaction: { opId: 1, kind: 'edit' }
  };
  const telemetry: TelemetryEvent = { type: 'telemetry', residentTiles: 2, gpuBytes: 40, renderMs: 1, debugPages: [] };
  receive(state);
  receive(telemetry);
  receive({ ...telemetry, debugPages: undefined });
  flush();
  expect(events.paging().debugPages).toBe(telemetry.debugPages);
  expect(events.metrics()).toEqual({ tiles: 2, gpu: 40, ms: 1 });

  events.resetForReplacement();
  flush();
  expect(events.missingTiles()).toBe(0);
  expect(events.transaction()).toBeUndefined();
  expect(events.paging()).toEqual({});
  expect(events.metrics()).toEqual({ tiles: 0, gpu: 0, ms: 0 });

  const replacement = {
    ...state,
    document: { ...state.document },
    camera: { ...state.camera, zoom: 2 },
    features: { example: true }
  };
  events.forConnection(lifecycle)(replacement);
  flush();
  expect(events.state()).toBe(replacement.document);
  expect(events.restored()).toEqual({ camera: replacement.camera, features: replacement.features });
});

it('classifies runtime errors and forwards only foreground failures to the connection', () => {
  const { receive, lifecycle, onError } = setup();
  receive({ type: 'error', message: 'No adapter', code: 'adapter', recoverable: false });
  receive({ type: 'error', message: 'Device lost', recoverable: true });
  receive({ type: 'error', message: 'Could not autosave', recoverable: false, background: true });
  expect(onError.mock.calls.map(([error]) => error)).toEqual([
    expect.objectContaining({ kind: 'engine', code: 'unsupported', message: 'No adapter' }),
    expect.objectContaining({ kind: 'gpu', code: 'lost', message: 'Device lost' }),
    expect.objectContaining({ kind: 'engine', code: 'failed', message: 'Could not autosave' })
  ]);
  expect(lifecycle.runtimeError.mock.calls).toEqual([[false], [true]]);
});

it('delivers selection, replacement resets and frame timing until the subscribing owner disposes', () => {
  const { events, receive } = setup();
  const selection = vi.fn();
  const frame = vi.fn();
  const unsubscribe = createRoot((stop) => {
    events.on('selection', selection);
    events.on('frame', frame);
    return stop;
  });
  const selected = { type: 'selection', selection: emptySummary, hasClipboard: true } as const;
  const timing = { type: 'frame', renderMs: 2, queueWaitMs: 5 } as const;
  receive(selected);
  receive(timing);
  events.resetForReplacement();
  expect(selection.mock.calls).toEqual([[selected], [{ ...selected, hasClipboard: false }]]);
  expect(frame.mock.calls).toEqual([[timing]]);

  unsubscribe();
  events.resetSelection();
  receive(timing);
  expect(selection).toHaveBeenCalledTimes(2);
  expect(frame).toHaveBeenCalledOnce();
});

function setup() {
  return createRoot((stop) => {
    dispose = stop;
    const onError = vi.fn();
    const events = createEngineEvents(
      {
        settings: { debug: () => false, liveTail: () => false, adaptiveQuality: () => false },
        onError
      },
      undefined,
      vi.fn()
    );
    const lifecycle = {
      ready: vi.fn(),
      checkpointed: vi.fn(),
      disposed: vi.fn(),
      storageLock: vi.fn(),
      runtimeError: vi.fn()
    };
    return { events, receive: events.forConnection(lifecycle), lifecycle, onError };
  });
}

// @vitest-environment jsdom
import { defaultBrush } from '@app-game/paint-core/brush';
import { defaultCamera } from '@app-game/paint-core/camera';
import { createDocument } from '@app-game/paint-core/document';
import { listLiveTiles } from '@app-game/paint-core/liveDrawing';
import { emptySummary } from '@app-game/paint-core/selectionMask';
import { openLiveConnection } from '@app-game/paint-live/client';
import { ok } from 'neverthrow';
import { createRoot, createSignal, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { decodeLiveMessage, encodeLiveMessage } from '../live/liveMessages';
import { createDocumentFeatures } from './createDocumentFeatures';

vi.mock('@app-game/paint-live/client', () => ({ openLiveConnection: vi.fn() }));

it('broadcasts layer changes without relisting or sending a drawing after a feature change', async () => {
  vi.useFakeTimers();
  const drawing = createDocument();
  const [camera] = createSignal(defaultCamera());
  const [brush] = createSignal(defaultBrush());
  type Engine = Parameters<typeof createDocumentFeatures>[0]['engine'];
  const [folder] = createSignal<ReturnType<Engine['folder']>>(undefined);
  const [layersInRegions] = createSignal<ReturnType<Engine['layersInRegions']>>({});
  const [layersInView] = createSignal<ReturnType<Engine['layersInView']>>([]);
  const size = { width: 128, height: 128 };
  const send = vi.fn<ReturnType<typeof openLiveConnection>['send']>(() => true);
  const connect = vi.mocked(openLiveConnection).mockReturnValue({ send, buffered: () => 0, close: vi.fn() });
  const liveList = vi.fn<Engine['liveList']>(async (region, limit) => {
    const { listing } = listLiveTiles({
      layers: drawing.layers, nodes: drawing.nodes, activeId: drawing.activeId, linearBlending: drawing.linearBlending()
    }, region, () => { throw new Error('No tile data in this drawing.'); }, limit);
    return ok(listing);
  });
  const [state, setState] = createSignal(drawing.state());
  const { live, dispose } = createRoot((dispose) => ({
    dispose,
    live: createDocumentFeatures({
      engine: {
        state, canEdit: () => true, isDrawing: () => false, features: () => drawing.features, send: vi.fn(),
        folder, layersInRegions, layersInView, liveList,
        liveRead: async () => ok([])
      },
      camera: { camera, current: camera, navigate: vi.fn() },
      size: () => size, cursor: () => undefined,
      selection: { busy: () => false, summary: () => emptySummary }, tools: { brush },
      operate: vi.fn(), runEdit: vi.fn(), onError: vi.fn()
    }).live
  }));
  const drawingMessages = () => send.mock.calls.map(([payload]) => decodeLiveMessage(payload))
    .filter(({ type }) => type === 'drawing');

  try {
    live.start();
    flush();
    const [relay] = connect.mock.lastCall!;
    relay.onPayload(encodeLiveMessage({ type: 'hello' }), 'viewer');
    await vi.advanceTimersByTimeAsync(200);
    expect(drawingMessages()).toHaveLength(1);
    liveList.mockClear();
    send.mockClear();

    drawing.setFeature('symmetry', { mode: 'vertical' });
    setState(drawing.state());
    flush();
    await vi.advanceTimersByTimeAsync(200);
    expect(liveList).not.toHaveBeenCalled();
    expect(drawingMessages()).toHaveLength(0);

    drawing.changeLayer({ type: 'update', id: drawing.activeId, patch: { name: 'Ink' } });
    setState(drawing.state());
    flush();
    await vi.advanceTimersByTimeAsync(200);
    expect(liveList).toHaveBeenCalledOnce();
    expect(drawingMessages()).toMatchObject([{ layers: [{ name: 'Ink' }] }]);
  } finally {
    live.stop();
    dispose();
    vi.useRealTimers();
  }
});

// @vitest-environment jsdom
import { defaultBrush } from '@app-game/paint-core/brush';
import { createRoot, createSignal } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { fourLayers, seededDocument } from '../../shared/seededLayers';
import { createLayerProperties } from '../properties';
import { createOperatorDispatcher, createOperatorRegistry, type OperatorDispatchEvent } from './createOperatorRegistry';
import { dispatchPropertyWrite } from './dispatchPropertyWrite';
import { createPaintOperators, type PaintOperatorSession } from './paintOperators';

it('dispatches the property handle and explicit operator to the same resolved opacity operation', async () => {
  await createRoot(async (dispose) => {
    try {
      const drawing = seededDocument(fourLayers);
      const [state] = createSignal(drawing.state());
      const ink = state().nodes.find((node) => node.name === 'Ink')!.id;
      const operate = vi.fn<PaintOperatorSession['operate']>(async () => ({ status: 'committed' }));
      const events: OperatorDispatchEvent[] = [];
      const dispatcher = createOperatorDispatcher(
        { operate } as unknown as PaintOperatorSession,
        createOperatorRegistry(createPaintOperators())
      );
      dispatcher.observe((event) => events.push(event));
      const { opacity } = createLayerProperties({ state }).layer(ink);

      const part = await dispatchPropertyWrite(dispatcher, opacity, 0.5, 'part');
      const debug = await dispatcher.dispatch('layer.setOpacity', { id: ink, opacity: 0.5 }, { source: 'debug' });

      expect(part).toMatchObject({ status: 'committed', requestId: expect.any(String) });
      expect(debug).toMatchObject({ status: 'committed', requestId: expect.any(String) });
      expect(part).not.toEqual(debug);
      const operation = { id: 'layer.setOpacity', params: { id: ink, opacity: 0.5 } };
      expect(operate.mock.calls).toEqual([
        [operation, part && 'requestId' in part && part.requestId],
        [operation, 'requestId' in debug && debug.requestId]
      ]);
      expect(events.map(({ source, outcome }) => ({ source, outcome }))).toEqual([
        { source: 'part', outcome: part },
        { source: 'debug', outcome: debug }
      ]);
    } finally {
      dispose();
    }
  });
});

it('refuses a layer property value the operator schema does not accept', async () => {
  await createRoot(async (dispose) => {
    try {
      const operate = vi.fn();
      const dispatcher = createOperatorDispatcher(
        { operate } as unknown as PaintOperatorSession,
        createOperatorRegistry(createPaintOperators()),
        { onError: () => {} }
      );
      const outcome = await dispatcher.dispatch(
        'layer.action',
        { type: 'update', id: 'ink', patch: { opacity: 1.5 } },
        { source: 'debug' }
      );

      expect(outcome).toMatchObject({ status: 'refused', requestId: expect.any(String) });
      expect(operate).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });
});

it('refuses a brush size outside 1 to the brush’s maximum instead of applying it', () => {
  createRoot((dispose) => {
    try {
      const updateBrush = vi.fn();
      const dispatcher = createOperatorDispatcher(
        { tools: { brush: defaultBrush, updateBrush } } as unknown as PaintOperatorSession,
        createOperatorRegistry(createPaintOperators())
      );

      expect(dispatcher.dispatch('brush.setSize', { size: 0.01 })).toMatchObject({ status: 'invalid-params' });
      expect(dispatcher.dispatch('brush.setSize', { size: 1e7 })).toMatchObject({
        status: 'disabled',
        message: expect.stringMatching(/maximum of 512 px/)
      });
      expect(dispatcher.dispatch('brush.setSize', { size: 512 })).toMatchObject({ status: 'ok' });
      expect(updateBrush.mock.calls).toEqual([[{ size: 512 }]]);
    } finally {
      dispose();
    }
  });
});

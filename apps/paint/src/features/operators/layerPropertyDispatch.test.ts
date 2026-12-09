// @vitest-environment jsdom
import { defaultBrush } from '@app-game/paint-core/brush';
import { createRoot, createSignal } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { fourLayers, seededDocument } from '../../shared/seededLayers';
import { createLayerProperties } from '../properties';
import { createOperatorDispatcher, createOperatorRegistry, type OperatorDispatchEvent } from './createOperatorRegistry';
import { dispatchPropertyWrite } from './dispatchPropertyWrite';
import { createPaintOperators, type PaintOperatorSession } from './paintOperators';

it('sends a layer property edit and the equal operator call through layer.action once, with one trace', async () => {
  await createRoot(async (dispose) => {
    try {
      const drawing = seededDocument(fourLayers);
      const [state] = createSignal(drawing.state());
      const ink = state().nodes.find((node) => node.name === 'Ink')!.id;
      const edit = vi.fn();
      const events: OperatorDispatchEvent[] = [];
      const dispatcher = createOperatorDispatcher(
        { edit } as unknown as PaintOperatorSession,
        createOperatorRegistry(createPaintOperators())
      );
      dispatcher.observe((event) => events.push(event));
      const { opacity } = createLayerProperties({ state }).layer(ink);

      // The control's path: the handle's command through the dispatcher.
      await dispatchPropertyWrite(dispatcher, opacity, 0.5, 'part');
      // The MCP and debug path: the same operator with the same input.
      await dispatcher.dispatch(
        'layer.action',
        { type: 'update', id: ink, patch: { opacity: 0.5 } },
        { source: 'debug' }
      );

      expect(edit.mock.calls).toEqual([
        [{ type: 'layer', action: { type: 'update', id: ink, patch: { opacity: 0.5 } } }],
        [{ type: 'layer', action: { type: 'update', id: ink, patch: { opacity: 0.5 } } }]
      ]);
      expect(events.map(({ id, params, outcome }) => ({ id, params, outcome }))).toEqual([
        {
          id: 'layer.action',
          params: { type: 'update', id: ink, patch: { opacity: 0.5 } },
          outcome: { status: 'ok', value: undefined }
        },
        {
          id: 'layer.action',
          params: { type: 'update', id: ink, patch: { opacity: 0.5 } },
          outcome: { status: 'ok', value: undefined }
        }
      ]);
      expect(events.map((event) => event.source)).toEqual(['part', 'debug']);

      // An edit that changes nothing reaches no operator at all.
      expect(await dispatchPropertyWrite(dispatcher, opacity, 1, 'part')).toBeUndefined();
      expect(edit).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
    }
  });
});

it('refuses a layer property value the operator schema does not accept', async () => {
  await createRoot(async (dispose) => {
    try {
      const edit = vi.fn();
      const dispatcher = createOperatorDispatcher(
        { edit } as unknown as PaintOperatorSession,
        createOperatorRegistry(createPaintOperators()),
        { onError: () => {} }
      );
      const outcome = await dispatcher.dispatch(
        'layer.action',
        { type: 'update', id: 'ink', patch: { opacity: 1.5 } },
        { source: 'debug' }
      );

      expect(outcome.status).toBe('invalid-params');
      expect(edit).not.toHaveBeenCalled();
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

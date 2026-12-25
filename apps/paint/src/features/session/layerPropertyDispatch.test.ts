// @vitest-environment jsdom
import { defaultBrush } from '@app-game/paint-core/brush';
import type { OperationCommand, OperationSettlement } from '@app-game/paint-core/operations/document';
import { createRoot, createSignal } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { fourLayers, seededDocument } from '../../shared/seededLayers';
import { createLayerProperties } from '../properties';
import {
  createOperatorDispatcher, createOperatorRegistry, createPaintOperators, dispatchPropertyWrite,
  type OperatorDispatchEvent, type PaintOperatorSession
} from '../operators';
import { createEditGate, createModalFinishes } from './createEditGate';

it('routes property and explicit opacity writes through the gate with their own request IDs', async () => {
  await createRoot(async (dispose) => {
    try {
      const drawing = seededDocument(fourLayers);
      const [state] = createSignal(drawing.state());
      const ink = state().nodes.find((node) => node.name === 'Ink')!.id;
      const operate = vi.fn<(command: OperationCommand) => Promise<OperationSettlement>>();
      operate.mockResolvedValueOnce({ status: 'committed' }).mockResolvedValueOnce({
        status: 'noop', reason: 'The layer already has those values.'
      });
      const gate = createEditGate({
        engine: { operate, send: vi.fn(), runEdit: vi.fn(), session: () => undefined },
        selection: { cancel: vi.fn(), action: vi.fn() },
        transform: { cancel: vi.fn(), end: vi.fn() },
        localUndo: { cancel: vi.fn() },
        active: () => new Set(),
        recorder: { command: vi.fn() },
        finishes: createModalFinishes()
      });
      const events: OperatorDispatchEvent[] = [];
      const dispatcher = createOperatorDispatcher(
        gate as unknown as PaintOperatorSession,
        createOperatorRegistry(createPaintOperators())
      );
      dispatcher.observe((event) => events.push(event));
      const { opacity } = createLayerProperties({ state }).layer(ink);

      const part = await dispatchPropertyWrite(dispatcher, opacity, 0.5, 'part');
      const debug = await dispatcher.dispatch('layer.setOpacity', { id: ink, opacity: 0.5 }, { source: 'debug' });

      expect(part).toMatchObject({ status: 'committed', requestId: expect.any(String) });
      expect(debug).toMatchObject({ status: 'noop', requestId: expect.any(String) });
      expect(part).not.toEqual(debug);
      expect(operate.mock.calls.flat()).toMatchObject([
        {
          type: 'operation', requestId: part && 'requestId' in part && part.requestId,
          operation: { id: 'layer.action', params: { type: 'update', id: ink, patch: { opacity: 0.5 } } }
        },
        {
          type: 'operation', requestId: 'requestId' in debug && debug.requestId,
          operation: { id: 'layer.setOpacity', params: { id: ink, opacity: 0.5 } }
        }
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

      expect(outcome).toMatchObject({ status: 'refused', code: 'invalid-params', requestId: expect.any(String) });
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

      expect(dispatcher.dispatch('brush.setSize', { size: 0.01 })).toMatchObject({ status: 'refused', code: 'invalid-params' });
      expect(dispatcher.dispatch('brush.setSize', { size: 1e7 })).toMatchObject({
        status: 'refused',
        code: 'disabled',
        reason: expect.stringMatching(/maximum of 512 px/)
      });
      expect(dispatcher.dispatch('brush.setSize', { size: 512 })).toMatchObject({ status: 'committed' });
      expect(updateBrush.mock.calls).toEqual([[{ size: 512 }]]);
    } finally {
      dispose();
    }
  });
});

it.each(['layer.delete', 'layer.duplicate'])('refuses a stale target for %s with missing-target', (id) => {
  const operate = vi.fn();
  const document = seededDocument(fourLayers);
  const dispatcher = createOperatorDispatcher(
    { engine: { state: document.state }, ready: () => true, operate } as unknown as PaintOperatorSession,
    createOperatorRegistry(createPaintOperators())
  );

  expect(dispatcher.canRun(id, { id: 'removed' })).toBe(false);
  expect(dispatcher.dispatch(id, { id: 'removed' })).toMatchObject({ status: 'refused', code: 'missing-target' });
  expect(operate).not.toHaveBeenCalled();
});

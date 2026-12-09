import { expect, it } from 'vitest';
import { createPaintTrace } from './paintTrace';

it('keeps bounded ordered traffic, abbreviates payloads and retains GPU errors separately', () => {
  const trace = createPaintTrace(3);
  trace.observer.event({ type: 'error', code: 'validation', message: 'Invalid buffer', recoverable: true });
  trace.observer.command({ type: 'undo' });
  trace.observer.event({ type: 'ready' });
  trace.observer.command({ type: 'redo' });
  trace.observer.command({ type: 'end' });
  trace.observer.command({
    type: 'samples',
    samples: Array.from({ length: 1000 }, (_, x) => ({ x, y: 0, pressure: 1, time: x }))
  });
  trace.observer.event({ type: 'download', name: 'drawing.paint', blob: new Blob(['abcd']) });
  trace.observer.event({ type: 'disposed' });
  trace.observer.event({ type: 'frame', renderMs: 0, queueWaitMs: 0 });
  trace.observer.event({
    type: 'telemetry',
    gpuBytes: 0,
    residentTiles: 0,
    renderMs: 0,
    debugPendingSaves: 2
  });

  const result = trace.read();
  expect(trace.pendingSaves()).toBe(2);
  expect(result.commands.map(({ type }) => type)).toEqual(['redo', 'end', 'samples']);
  expect(result.commands[2]?.details.samples).toMatchObject({ count: 1000, first: { x: 0 }, last: { x: 999 } });
  expect(result.events.map(({ type }) => type)).toEqual(['ready', 'download', 'disposed']);
  expect(result.events[1]?.details.blob).toEqual({ bytes: 4, type: '' });
  expect(result.errors).toMatchObject([{ code: 'validation', message: 'Invalid buffer' }]);
  expect(result.gpuErrors).toEqual(result.errors);
  expect(result.commands[2]!.sequence).toBeLessThan(result.events[1]!.sequence);

  trace.acknowledged(trace.watermark());
  trace.recordOperator({
    id: 'tool.choose',
    params: { tool: 'eraser' },
    outcome: { status: 'ok', value: undefined },
    source: 'debug'
  });
  expect(trace.read().operators).toMatchObject([
    { id: 'tool.choose', source: 'debug', status: 'ok', params: { tool: 'eraser' } }
  ]);
  trace.clear();
  expect(trace.read()).toEqual({ commands: [], events: [], operators: [], errors: [], gpuErrors: [], receipts: [] });
  expect(trace.unacknowledged()).toBe(0);
});

it('deduplicates recent errors by source and message, counts repeats, and bounds details', () => {
  const trace = createPaintTrace(2);
  trace.recordPageError({ source: 'console.warn', message: 'repeat', stack: 's'.repeat(5_000) });
  trace.recordPageError({ source: 'window.error', message: 'repeat' });
  trace.recordPageError({ source: 'console.warn', message: 'repeat' });
  const [warn, thrown] = trace.read().errors;
  expect(warn).toMatchObject({ source: 'console.warn', count: 2, stack: 's'.repeat(4_096) });
  expect(warn!.lastTime).toBeGreaterThanOrEqual(warn!.time);
  expect(thrown).toMatchObject({ source: 'window.error', count: 1 });

  trace.recordPageError({ source: 'unhandledrejection', message: 'x'.repeat(3_000) });
  expect(trace.read().errors.map(({ source, message }) => [source, message])).toEqual([
    ['window.error', 'repeat'], ['unhandledrejection', 'x'.repeat(2_048)]
  ]);
});

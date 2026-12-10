import { expect, it, vi } from 'vitest';
import { observePaintBreadcrumbs, syncPaintFrameBreadcrumbs } from './paintBreadcrumbs';
import type { PaintBreadcrumb } from './paintBreadcrumbSchema';
import { createPaintTrace } from './paintTrace';

it('keeps bounded ordered traffic, abbreviates payloads and retains GPU errors separately', () => {
  const trace = createPaintTrace(3);
  trace.observer.event({ type: 'error', code: 'validation', message: 'Invalid buffer', recoverable: true });
  trace.observer.command({ type: 'operation', operation: { id: 'history.undo' }, requestId: 'undo' });
  trace.observer.event({ type: 'ready' });
  trace.observer.command({ type: 'operation', operation: { id: 'history.redo' }, requestId: 'redo' });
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
  expect(result.commands.map(({ type }) => type)).toEqual(['operation', 'end', 'samples']);
  expect(result.commands[0]?.details).toMatchObject({ operation: { id: 'history.redo' }, requestId: 'redo' });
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
    outcome: { status: 'committed', requestId: 'operation-1' },
    source: 'debug'
  });
  expect(trace.read().operators).toMatchObject([
    { id: 'tool.choose', source: 'debug', status: 'committed', params: { tool: 'eraser' } }
  ]);
  trace.clear();
  expect(trace.read()).toEqual({ commands: [], events: [], operators: [], errors: [], warnings: [], gpuErrors: [], receipts: [] });
  expect(trace.unacknowledged()).toBe(0);
});

it('deduplicates and bounds page diagnostics in separate warning and error rings', () => {
  const trace = createPaintTrace(2);
  trace.recordPageError({ source: 'console.warn', message: 'repeat', stack: 's'.repeat(5_000) });
  trace.recordPageError({ source: 'window.error', message: 'repeat' });
  trace.recordPageError({ source: 'console.warn', message: 'repeat' });
  trace.recordPageError({ source: 'window.error', message: 'repeat' });
  const { warnings: [warn], errors: [thrown] } = trace.read();
  expect(warn).toMatchObject({ source: 'console.warn', count: 2, stack: 's'.repeat(4_096) });
  expect(warn!.lastTime).toBeGreaterThanOrEqual(warn!.time);
  expect(thrown).toMatchObject({ source: 'window.error', count: 2 });
  expect(trace.recentErrors()).toEqual([thrown]);

  trace.recordPageError({ source: 'unhandledrejection', message: 'x'.repeat(3_000) });
  trace.recordPageError({ source: 'console.error', message: 'different error' });
  trace.recordPageError({ source: 'console.warn', message: 'another warning' });
  trace.recordPageError({ source: 'solid-strict-read', warning: true, message: 'strict warning' });
  expect(trace.read().errors.map(({ source, message }) => [source, message])).toEqual([
    ['unhandledrejection', 'x'.repeat(2_048)], ['console.error', 'different error']
  ]);
  expect(trace.read().warnings.map(({ message }) => message)).toEqual(['another warning', 'strict warning']);
});

it('records a repeated storage fault in each sequence window', () => {
  const trace = createPaintTrace(3);
  const storageFault = { type: 'error', message: 'Checkpoint write failed', recoverable: true } as const;
  trace.observer.event(storageFault);
  const sequence = trace.read().errors.at(-1)!.sequence;

  trace.observer.event(storageFault);
  const errorsSince = trace.recentErrors().filter((entry) => entry.sequence > sequence);
  expect(errorsSince).toMatchObject([{ source: 'engine', message: storageFault.message, count: 1 }]);
  expect(trace.read().errors).toHaveLength(2);

  const gpuFault = { ...storageFault, code: 'validation' } as const;
  trace.observer.event(gpuFault);
  trace.observer.event(gpuFault);
  expect(trace.read().errors).toHaveLength(3);
  expect(trace.read().gpuErrors).toEqual(trace.read().errors.slice(-2));
  expect(trace.read().gpuErrors[0]!.sequence).toBeLessThan(trace.read().gpuErrors[1]!.sequence);
});

it('relays requests and errors immediately and coalesces frames to ten per second', () => {
  vi.useFakeTimers();
  const events: PaintBreadcrumb[] = [];
  const stop = observePaintBreadcrumbs((batch) => events.push(...batch));
  syncPaintFrameBreadcrumbs(true);
  try {
    const trace = createPaintTrace(3, true);
    trace.observer.command({ type: 'end' });
    trace.observer.event({ type: 'error', message: 'Engine stopped', recoverable: false });
    expect(events.map(({ kind }) => kind)).toEqual(['request', 'error']);

    for (let i = 0; i < 200; i++) {
      trace.observer.event({ type: 'frame', renderMs: 0, queueWaitMs: 0 });
      vi.advanceTimersByTime(5);
    }

    const frames = events.filter(({ kind }) => kind === 'frame');
    expect(frames).toHaveLength(10);
    expect(frames[0]!.frame).toBe(1);
    expect(frames.at(-1)!.frame).toBe(181);
  } finally {
    syncPaintFrameBreadcrumbs(false);
    stop();
    vi.useRealTimers();
  }
});

it('drops frame events the engine emits for the performance monitor while nothing can read frame breadcrumbs', () => {
  vi.useFakeTimers();
  const events: PaintBreadcrumb[] = [];
  const stop = observePaintBreadcrumbs((batch) => events.push(...batch));
  try {
    const trace = createPaintTrace(3, true);
    trace.observer.event({ type: 'frame', renderMs: 0, queueWaitMs: 0 });
    vi.advanceTimersByTime(500);
    expect(events).toEqual([]);

    trace.observer.event({ type: 'error', message: 'Engine stopped', recoverable: false });
    expect(events.map(({ kind }) => kind)).toEqual(['error']);

    syncPaintFrameBreadcrumbs(true);
    trace.observer.event({ type: 'frame', renderMs: 0, queueWaitMs: 0 });
    vi.advanceTimersByTime(10);
    expect(events.map(({ kind }) => kind)).toEqual(['error', 'frame']);
  } finally {
    syncPaintFrameBreadcrumbs(false);
    stop();
    vi.useRealTimers();
  }
});

it('keeps the retired transport generation on late receipts and disposal', () => {
  vi.useFakeTimers();
  const events: PaintBreadcrumb[] = [];
  const stop = observePaintBreadcrumbs((batch) => events.push(...batch));
  try {
    const { observer } = createPaintTrace(8, true);
    observer.command({ type: 'init', generation: 8, size: { width: 1, height: 1 }, dpr: 1 });
    observer.command({ type: 'init', generation: 9, size: { width: 1, height: 1 }, dpr: 1 });
    observer.event({ type: 'receipt', receipt: {
      kind: 'stroke', status: 'committed', opId: 2, revision: 1, dirtyLayers: []
    } }, 8);
    observer.event({ type: 'disposed' }, 8);
    observer.event({ type: 'ready' }, 9);
    vi.runOnlyPendingTimers();
    expect(events.filter(({ kind }) => kind === 'receipt' || kind === 'phase')).toMatchObject([
      { kind: 'receipt', generation: 8, opId: 2 },
      { kind: 'phase', generation: 8, phase: 'disposed' },
      { kind: 'phase', generation: 9, phase: 'ready' }
    ]);
  } finally {
    stop();
    vi.useRealTimers();
  }
});

import { expect, it } from 'vitest';
import { decodePaintInput, decodePaintOutput, encodePaintInput, encodePaintOutput } from './envelope';
import { filterPaintSamples } from './validate';

it('routes shared wire tags by action and keeps binary payloads intact', () => {
  const stats = encodePaintInput({ type: 'brush-resources', requestId: 'stats', action: 'stats' }, 1, 2);
  const fault = encodePaintInput({ type: 'debug-probe', requestId: 'fault', probe: { kind: 'inject-fault', fault: 'device-lost' } }, 1, 3);
  const settle = encodePaintInput({ type: 'debug-probe', requestId: 'settle', probe: { kind: 'settle', persisted: false } }, 1, 4);
  const resource = { id: 'tip', width: 1, height: 1, format: 'r8unorm' as const, pixels: new Uint8Array([240]) };
  const put = encodePaintInput({ type: 'brush-resources', requestId: 'tip', action: 'put', resource }, 1, 5);
  expect([stats.channel, fault.channel, settle.channel, put.channel]).toEqual(['query', 'command', 'query', 'command']);
  expect(decodePaintInput(put, () => false)).toBe(put);
  expect(decodePaintInput({ ...put, version: 2 }, () => false)).toBeUndefined();
  expect(decodePaintInput({ ...put, channel: 'query' }, () => false)).toBeUndefined();
  expect(decodePaintInput({ ...put, generation: 0 }, () => false)).toBeUndefined();
  expect(decodePaintInput({ ...put, seq: 1.5 }, () => false)).toBeUndefined();

  const download = { type: 'download' as const, blob: new Blob(['paint']), name: 'drawing.paint' };
  expect(decodePaintOutput(encodePaintOutput(download, 1, 1))?.channel).toBe('event');
  expect(decodePaintOutput(encodePaintOutput({ ...download, requestId: 'export' }, 1, 2))?.channel).toBe('reply');
});

it('rejects malformed input before coalescing or invoking an unregistered observer', () => {
  const input = { type: 'samples', samples: [{ x: 0, y: -10, pressure: 1, time: 20, tiltY: 30 }] } as const;
  const stream = { version: 1, generation: 1, seq: 1, channel: 'stream', payload: input };
  expect(decodePaintInput(input, () => false)).toBeUndefined();
  expect(decodePaintInput(stream, () => false)?.payload).toEqual(input);
  expect(decodePaintInput({ ...stream, payload: { ...input, predicted: 20 } }, () => false)).toBeUndefined();
  const command = { ...stream, channel: 'command' };
  const malformed = { ...command, payload: {
    type: 'operation', requestId: 'bad-layer',
    operation: { id: 'layer.action', params: { type: 'update', id: 'x', patch: { visible: null } } }
  } };
  expect(decodePaintInput(malformed, () => false)).toBeUndefined();
  const observer = encodePaintInput({ type: 'layer-thumbnails', size: 48 }, 1, 2);
  expect(decodePaintInput(observer, () => false)).toBeUndefined();
  expect(decodePaintInput({ ...observer, payload: { type: 'layer-thumbnails', size: NaN } }, () => true)).toBeUndefined();
  expect(decodePaintInput(observer, () => true)).toBeDefined();
});

it.each([
  { type: 'undo' },
  { type: 'layer', action: { type: 'add' } },
  { type: 'selection', action: 'cut', layerId: 'x', revision: 2 },
  { type: 'feature', feature: 'symmetry', command: {} },
  { type: 'import', text: '{}' }
])('rejects the legacy $type mutation on the connection', (payload) => {
  expect(decodePaintInput({ version: 1, generation: 1, seq: 2, channel: 'command', payload }, () => false)).toBeUndefined();
});

it('retains an admitted sample packet while dropping a malformed prediction', () => {
  const samples = [{ x: 0, y: -10, pressure: 1, time: 20, tiltY: 30 }];
  const packet = encodePaintInput({ type: 'samples', samples, predicted: [{ ...samples[0]!, tiltX: NaN }] }, 3, 2);
  const input = decodePaintInput(packet, () => false);
  expect(input).toMatchObject({ generation: 3, seq: 2 });
  const counts: number[] = [];
  expect(filterPaintSamples(input!.payload, (count) => counts.push(count))).toEqual({ type: 'samples', samples, predicted: [] });
  expect(counts).toEqual([1]);
});

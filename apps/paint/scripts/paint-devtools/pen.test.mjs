import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { benchmarkBrush, benchmarkSchema } from './penBenchmark.mjs';
import {
  extractStrokes, generatePen, generateSchema, librarySchema, loadPen, penLibrary, summarizeStroke, transformPen
} from './penLibrary.mjs';
import { strokeGeometry } from './strokeCompare.mjs';

const source = { recordingId: 'fixture:pen-mask', index: 1 };
const { events } = await loadPen(source);

test('lists the portable fixture offline and rejects ambiguous sources or directory traversal', async () => {
  assert.ok((await penLibrary({})).recordings.includes(source.recordingId));
  assert.equal((await penLibrary(source)).strokes[0].events, 7);
  assert.equal(librarySchema.safeParse({ recordingId: '../recordings' }).success, false);
  for (const invalid of [{}, { ...source, path: 'take' }, { ...source, index: 0 }]) {
    assert.equal(generateSchema.safeParse({ source: invalid }).success, false);
  }
  await assert.rejects(loadPen({ ...source, index: 2 }), /Found 1/);
});

test('isolates one complete canvas contact and rebases both packet and sample times without changing the take', () => {
  const down = { ...events[0], time: 100, target: 'canvas[aria-label="Drawing canvas"]' };
  const move = { ...events[1], time: 110, type: 'pointerrawupdate', coalesced: [
    { ...events[1], time: 105 }, { ...events[2], time: 110 }
  ] };
  const up = { ...events.at(-1), time: 120 };
  const strokes = extractStrokes([
    move, up, { ...down, target: 'button' }, up,
    down, { ...up, type: 'pointercancel' }, up,
    down, { ...up, pointerType: 'touch' }, { ...up, pointerId: 13 }, { kind: 'key' }, move, up, down
  ]);
  assert.equal(strokes.length, 1);
  assert.deepEqual(strokes[0].map(p => p.time), [0, 10, 20]);
  assert.deepEqual(strokes[0][1].coalesced.map(p => p.time), [5, 10]);
  assert.equal(move.coalesced[0].time, 105);
  assert.equal(summarizeStroke(strokes[0]).rawUpdates, 1);
});

test('preserves duplicate raw/move observations, jitter and axes while varying trajectory and cadence', () => {
  const raw = {
    ...events[2], type: 'pointerrawupdate', tiltX: 30, altitudeAngle: Math.PI / 3,
    coalesced: [{ ...events[1], clientY: 397.2 }, events[2]]
  };
  const input = [events[0], raw, events[2], ...events.slice(3)];
  const original = transformPen(input, generateSchema.parse({ source }));
  assert.deepEqual(original, input);
  const hashes = new Set();
  for (const shape of ['recorded', 'circle', 'line', 'spiral', 'hatch', 'zigzag']) {
    const args = generateSchema.parse({ source, shape, speed: 2, size: 150, rotation: 15, pressure: 2, tilt: 0.5 });
    const transformed = transformPen(input, args);
    assert.deepEqual(transformed, transformPen(input, args));
    assert.equal(transformed[1].time, 24);
    assert.equal(transformed[1].tiltX, 15);
    assert.equal(transformed[1].pressure, 1);
    assert.equal(transformed[1].coalesced[0].pressure, 0.76);
    assert.equal(transformed[1].coalesced[0].time, 12);
    assert.deepEqual(transformed[1].coalesced[1], transformed[2]);
    assert.equal(transformed.at(-1).pressure, 0);
    hashes.add(summarizeStroke(transformed).inputHash);
  }
  assert.equal(hashes.size, 6);
  assert.throws(() => transformPen([events[0]], generateSchema.parse({ source, shape: 'circle' })), /moving pen/);
});

test('generated paths reload with the exact input hash and without the drawing, tool state or notes', async t => {
  const result = await generatePen(generateSchema.parse({ source, bend: 32, speed: 3 }));
  t.after(() => rm(dirname(result.source.path), { recursive: true, force: true }));
  const saved = JSON.parse(await readFile(result.source.path, 'utf8'));
  assert.deepEqual(saved.files, {});
  assert.deepEqual(saved.initial, {});
  assert.equal(saved.note, '');
  assert.equal(saved.duration, 48);
  const reloaded = await loadPen({ ...result.source, index: 1 });
  assert.equal(summarizeStroke(reloaded.events).inputHash, result.inputHash);
});

test('measures a two-pixel gap, shift, thickness change and edge loss separately', () => {
  const reference = ink(['.......', '#######', '.......']);
  const actual = ink(['....#..', '.#..##.', '....#.#']);
  const metrics = strokeGeometry(reference, actual, 16);
  assert.deepEqual(metrics, {
    axis: 'x', alphaThreshold: 16, missingPixels: 4, extraPixels: 3, missingSections: 3,
    gaps: 1, longestGap: 2, maxWidthDelta: 2, maxCenterShift: 1
  });
  assert.equal(strokeGeometry(ink(['.#', '.#', '.#']), ink(['.#', '..', '.#']), 16).gaps, 1);
  assert.throws(() => strokeGeometry(ink(['..']), ink(['..']), 16), /transparent background/);
  assert.throws(() => strokeGeometry(ink(['##']), ink(['..']), 16), /transparent background/);
  assert.throws(() => strokeGeometry(reference, ink(['..']), 16), /dimensions/);
});

function ink(rows) {
  const data = Buffer.from([...rows.join('')].flatMap(pixel => [0, 0, 0, pixel === '#' ? 255 : 0]));
  return { width: rows[0].length, height: rows.length, data };
}

test('checks budgets, excludes warmup, and restores the baseline after every stroke including a failed capture', async t => {
  const outputDir = await mkdtemp(join(tmpdir(), 'paint-benchmark-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const args = benchmarkSchema.parse({ source, runs: 1, maxInputP95Ms: 5, maxFrameP95Ms: 4, outputDir });
  const receipt = { kind: 'stroke', status: 'committed', opId: 42, revision: 2 };
  let drawn = false;
  let undos = 0;
  let failCapture = false;
  const invoke = async (method, params) => {
    switch (method) {
      case 'waitSettled':
        return {};
      case 'getDocumentHash':
        return drawn ? 'stroke' : 'blank';
      case 'replayPenStroke':
        assert.equal(drawn, false);
        drawn = true;
        return { receipt, timing: { processedInputAgeMs: { p95: 6 }, totalMs: { p95: 5 } }, errors: [], warnings: [] };
      case 'getLastReceipt':
        return receipt;
      case 'dispatch':
        assert.deepEqual(params, ['history.undo']);
        drawn = false;
        undos++;
        return { status: 'committed' };
      case 'readComposedPixels':
        if (failCapture) {
          throw new Error('readback failed');
        }
        return { width: 1, height: 1, data: 'AAAA/w==', channels: 4 };
      default:
        assert.fail(method);
    }
  };

  const report = await benchmarkBrush(args, invoke);
  assert.equal(report.passed, false);
  assert.equal(report.failures.length, 2);
  assert.equal(report.runs.length, 1);
  assert.equal(undos, 2);
  assert.equal(drawn, false);

  failCapture = true;
  await assert.rejects(benchmarkBrush(args, invoke), /readback failed/);
  assert.equal(undos, 4);
  assert.equal(drawn, false);

  const changed = (method, params) => method === 'getLastReceipt' ? { ...receipt, opId: 43 } : invoke(method, params);
  await assert.rejects(benchmarkBrush(args, changed), /without undoing another edit/);
  assert.equal(undos, 4);
});

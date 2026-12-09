import { describe, expect, it } from 'vitest';
import {
  buildFailureBundle,
  gremlinBundleVersion,
  gremlinRecordingVersion,
  parseFailureBundle
} from './bundle';
import type { GremlinAction } from './gremlin';
import { createPrng } from './prng';
import { shrinkSequence } from './shrink';

describe('createPrng', () => {
  it('produces identical streams for identical seeds and diverges for different seeds', () => {
    const first = createPrng(42);
    const second = createPrng(42);
    const other = createPrng(43);

    const a = Array.from({ length: 20 }, () => first.uint32());
    const b = Array.from({ length: 20 }, () => second.uint32());
    const c = Array.from({ length: 20 }, () => other.uint32());

    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });

  it('respects bounds in int, float, pick, weighted, and fork', () => {
    const rng = createPrng(1337);

    for (let index = 0; index < 100; index++) {
      const n = rng.int(-3, 5);
      expect(n).toBeGreaterThanOrEqual(-3);
      expect(n).toBeLessThanOrEqual(5);
      expect(Number.isInteger(n)).toBe(true);

      const x = rng.float(2, 4);
      expect(x).toBeGreaterThanOrEqual(2);
      expect(x).toBeLessThan(4);
    }

    const weightedCounts = { a: 0, b: 0 };
    for (let index = 0; index < 200; index++) {
      const value = rng.weighted([
        { value: 'a' as const, weight: 9 },
        { value: 'b' as const, weight: 1 }
      ]);
      weightedCounts[value]++;
    }

    expect(weightedCounts.a).toBeGreaterThan(weightedCounts.b);
    expect(weightedCounts.b).toBeGreaterThan(0);

    const forkedA = createPrng(99).fork();
    const forkedB = createPrng(99).fork();
    expect(forkedA.uint32()).toBe(forkedB.uint32());
  });
});

describe('shrinkSequence (ddmin)', () => {
  it('shrinks a 200-action sequence failing only when A precedes B to exactly [A, B]', async () => {
    const triggerA: GremlinAction = { kind: 'dispatch', id: 'layer.addMask' };
    const triggerB: GremlinAction = { kind: 'dispatch', id: 'layer.mergeDown' };
    const sequence: GremlinAction[] = Array.from({ length: 200 }, (_, index) => {
      if (index === 37) {
        return triggerA;
      }

      if (index === 142) {
        return triggerB;
      }

      return { kind: 'dispatch', id: 'brush.setSize', params: { size: (index % 50) + 1 } };
    });

    const fails = async (candidate: readonly GremlinAction[]) => {
      let sawA = false;
      for (const action of candidate) {
        if (action.kind === 'dispatch' && action.id === 'layer.addMask') {
          sawA = true;
        } else if (sawA && action.kind === 'dispatch' && action.id === 'layer.mergeDown') {
          return true;
        }
      }

      return false;
    };

    const result = await shrinkSequence(sequence, fails);

    expect(result.reproduced).toBe(true);
    expect(result.reduced).toBe(true);
    expect(result.originalLength).toBe(200);
    expect(result.minimized).toEqual([triggerA, triggerB]);
    expect(result.evaluations).toBeLessThan(120);
  });

  it('shrinks to a single element or empty sequence when appropriate', async () => {
    const items = Array.from({ length: 64 }, (_, index) => index);

    const single = await shrinkSequence(items, (candidate) => candidate.includes(49));
    expect(single.minimized).toEqual([49]);
    expect(single.reduced).toBe(true);

    const empty = await shrinkSequence(items, () => true);
    expect(empty.minimized).toEqual([]);
    expect(empty.reduced).toBe(true);

    const nonRepro = await shrinkSequence(items, () => false);
    expect(nonRepro.reproduced).toBe(false);
    expect(nonRepro.reduced).toBe(false);
    expect(nonRepro.minimized).toEqual(items);
  });
});

describe('failure bundle format', () => {
  it('exports and parses a Phase 0-compatible failure bundle with versioned actions', () => {
    const actions: GremlinAction[] = [
      { kind: 'dispatch', id: 'layer.add' },
      {
        kind: 'stroke',
        engine: { id: 'ribbon', settings: {} },
        tool: 'brush',
        pointerType: 'pen',
        points: [
          { x: 100, y: 120, pressure: 0.4, tiltX: 12, tiltY: -8, time: 0 },
          { x: 160, y: 150, pressure: 0.9, tiltX: 15, tiltY: -5, time: 20 }
        ]
      },
      { kind: 'fault', fault: 'storage-error' }
    ];

    const bundle = buildFailureBundle({
      seed: 777,
      originalLength: 40,
      sequence: actions,
      shrinkSteps: 18,
      violations: [{ kind: 'undo-redo-mismatch', message: 'Hash mismatch after redo.' }],
      diagnostics: {
        documentHash: 'deadbeef01234567',
        layerTileHashes: { 'layer-1': { '0,0': 'abcd' } },
        pageErrors: [],
        consoleErrors: []
      }
    });

    const roundTrip = parseFailureBundle(JSON.stringify(bundle));

    expect(roundTrip.documentHash).toBe('deadbeef01234567');
    expect(roundTrip.layerTileHashes).toEqual({ 'layer-1': { '0,0': 'abcd' } });
    expect(roundTrip.pageErrors).toEqual([]);
    expect(roundTrip.consoleErrors).toEqual([]);
    expect(roundTrip.recording.version).toBe(gremlinRecordingVersion);
    expect(roundTrip.recording.events.some((event) => event.kind === 'pointer' && event.type === 'pointerdown')).toBe(true);
    expect(roundTrip.recording.events.some((event) => event.kind === 'pointer' && event.type === 'pointerup')).toBe(true);
    expect(roundTrip.recording.events.some((event) => event.kind === 'command')).toBe(true);
    expect(roundTrip.actions.version).toBe(gremlinBundleVersion);
    expect(roundTrip.actions.seed).toBe(777);
    expect(roundTrip.actions.originalLength).toBe(40);
    expect(roundTrip.actions.shrinkSteps).toBe(18);
    expect(roundTrip.actions.sequence).toEqual(actions);

    expect(() => parseFailureBundle(JSON.stringify({ ...bundle, actions: { ...bundle.actions, version: 99 } }))).toThrow(
      /Unsupported/
    );
  });
});

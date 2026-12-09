import { createRenderGraphDiagnostics, type RenderGraphSnapshot } from '@app-game/paint-core/testing/gpu/renderGraph';
import { expect, it } from 'vitest';

it('reports delayed and out-of-order GPU readbacks while newer graphs keep presenting', () => {
  const snapshots: RenderGraphSnapshot[] = [];
  const graph = createRenderGraphDiagnostics(true, (snapshot) => snapshots.push(snapshot));
  const present = (frame: number, name: string) => graph.present(frame, [{ name, inputs: [], outputs: [] }], [
    { pass: name, cpuMs: 1, gpuMs: null }
  ]);

  const resolveFirst = present(1, 'first');
  const resolveSecond = present(2, 'second');
  const resolveThird = present(3, 'third');
  expect(snapshots.at(-1)).toMatchObject({ frame: 3, gpuFrame: null, pending: true });

  resolveSecond([{ pass: 'second', cpuMs: 1, gpuMs: 4 }]);
  expect(snapshots.at(-1)).toMatchObject({
    frame: 3, gpuFrame: 2, pending: false,
    passes: [{ name: 'third', gpuMs: null }],
    gpuPasses: [{ pass: 'second', gpuMs: 4 }]
  });
  resolveFirst([{ pass: 'first', cpuMs: 1, gpuMs: 2 }]);
  expect(snapshots).toHaveLength(4);

  present(4, 'fourth');
  expect(snapshots.at(-1)).toMatchObject({ frame: 4, gpuFrame: 2 });
  resolveThird([{ pass: 'third', cpuMs: 1, gpuMs: 6 }]);
  expect(snapshots.at(-1)).toMatchObject({ frame: 4, gpuFrame: 3, gpuPasses: [{ pass: 'third', gpuMs: 6 }] });
});

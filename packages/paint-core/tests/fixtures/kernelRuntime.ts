import { createBrushResources } from '@app-game/abr-paint/resources';
import { createMemoryStorage } from '../../src/composition/memoryStorage';
import { roundBrush } from '../../src/composition/roundBrushEngine';
import type { PaintModules } from '../../src/composition/contracts';
import { createDocument } from '../../src/document';
import type { PaintEvent } from '../../src/protocol';
import { createRawProcessor } from '../../src/strokeProcessors';
import { assemblePaintKernel, type PaintRuntimeOptions } from '../../src/runtime/paintKernel';
import type { MiddlewareHost } from '../../src/runtime/middleware';
import { createRendererDouble } from './rendererDouble';

/** Sets up the real scheduler and exposes its tables to phase tests. The caller controls initialization and cleanup. */
export function kernelRuntime(
  post: (event: PaintEvent) => void,
  options?: PaintRuntimeOptions,
  overrides?: Partial<PaintModules>
) {
  let host: MiddlewareHost | undefined;
  const { kernel, runtime } = assemblePaintKernel(post, () => {}, {
    document: createDocument,
    renderer: async () => createRendererDouble(),
    storage: createMemoryStorage(),
    resources: createBrushResources,
    engines: { round: roundBrush.engine },
    processors: { raw: createRawProcessor },
    selectEngine: () => 'round',
    selectProcessor: () => 'raw',
    features: [],
    edits: [],
    ...overrides
  }, options, { connect(value) { host = value; } });
  if (!host) {
    throw new Error('The test kernel did not connect its middleware.');
  }

  return { kernel, runtime, host };
}

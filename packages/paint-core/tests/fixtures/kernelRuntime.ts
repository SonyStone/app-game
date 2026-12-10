import { createBrushResources } from '@app-game/abr-paint/resources';
import { createMemoryStorage } from '../../src/composition/memoryStorage';
import { roundBrush } from '../../src/composition/roundBrushEngine';
import type { PaintModules } from '../../src/composition/contracts';
import { createDocument } from '../../src/document';
import type { PaintEvent } from '../../src/protocol';
import { createRawProcessor } from '../../src/strokeProcessors';
import { createPaintKernel, type PaintRuntimeOptions } from '../../src/runtime/paintKernel';
import type { RuntimeState } from '../../src/runtime/runtimeState';
import { createRendererDouble } from './rendererDouble';

/** Sets up the real scheduler and exposes its tables to phase tests. The caller controls initialization and cleanup. */
export function kernelRuntime(
  post: (event: PaintEvent) => void,
  options?: PaintRuntimeOptions,
  overrides?: Partial<PaintModules>
) {
  let runtime: RuntimeState | undefined;
  const kernel = createPaintKernel(post, () => {}, {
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
  }, options, { connect(state) { runtime = state; } });
  if (!runtime) {
    throw new Error('The test kernel did not connect its middleware.');
  }

  return { kernel, runtime };
}

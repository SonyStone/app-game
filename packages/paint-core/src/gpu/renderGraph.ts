/** Ready passes in the same tier run in declaration order. Dependencies always come first. */
const priority = {
  'interactive-stroke': 0,
  'viewport-present': 0,
  'virtual-page-refine': 1,
  'overview-lod': 2,
  thumbnails: 3,
  readback: 4
} as const;

/** Rectangle in backing pixels, supplied to passes as their clip. */
export type RenderClip = { x: number; y: number; width: number; height: number };

/** Persistent textures can be imported or read from a clean frame. Transients are local to one execution. */
export type GraphResource<Context> =
  | { lifetime: 'persistent' }
  | {
      lifetime: 'transient';
      /** Releases the frame's reference after encoding. Defer texture destruction until submission.
       * Must tolerate partial initialization on failure and must not throw.
       */
      release?: (context: Context) => void;
    };

/** A pass produces a distinct version of each output. Its damage policy also selects its clipping rectangle. */
export type GraphPass<Context, Resource extends string> = {
  name: string;
  inputs: readonly Resource[];
  outputs: readonly Resource[];
  priority: keyof typeof priority;
  /** Damaged passes are skipped on a clean viewport. Viewport passes run with the full backing rectangle. */
  clip: 'damage' | 'viewport';
  /** Tests a condition discovered by a dependency during execution. Readers must also handle the skipped output. */
  when?: (context: Context) => boolean;
  run: (context: Context, clip: RenderClip) => void | Promise<void>;
};

/** Optional frame profiler. Starting and ending a pass may encode work in its command batch. */
export type GraphProfiler = { start: (pass: string) => () => void };

/** Compiles reusable execution plans for the requested outputs and damage state of a frame. */
export function createRenderGraph<Context, Resource extends string>(
  resources: Record<Resource, GraphResource<Context>>,
  passes: readonly GraphPass<Context, Resource>[]
) {
  const producers = new Map<Resource, GraphPass<Context, Resource>>();
  for (const pass of passes) {
    for (const output of pass.outputs) {
      if (producers.has(output)) {
        throw new Error(`Multiple render passes produce ${output}. Use a separate resource version for each write.`);
      }

      producers.set(output, pass);
    }
  }

  return {
    /** Plans only passes reachable from the requested outputs. Clean persistent textures stop the traversal. */
    plan(outputs: readonly Resource[], damaged: boolean) {
      const live = new Set<GraphPass<Context, Resource>>();
      for (const output of outputs) {
        requireResource(output);
      }

      const pending = passes
        .filter((pass) => live.has(pass))
        .sort((a, b) => priority[a.priority] - priority[b.priority]);
      const ordered = [];
      while (pending.length) {
        const index = pending.findIndex((pass) =>
          pass.inputs.every((input) => {
            const producer = producers.get(input);
            return !producer || !live.has(producer);
          })
        );
        if (index < 0) {
          throw new Error('Render pass dependencies contain a cycle.');
        }

        const [pass] = pending.splice(index, 1);
        live.delete(pass!);
        ordered.push(pass!);
      }

      const lastUse = new Map<Resource, number>();
      for (const [index, pass] of ordered.entries()) {
        for (const resource of [...pass.inputs, ...pass.outputs]) {
          lastUse.set(resource, index);
        }
      }

      const steps = ordered.map((pass) => ({ pass, releases: [] as ((context: Context) => void)[] }));
      for (const [key, index] of lastUse) {
        const resource = resources[key];
        if (resource.lifetime === 'transient' && resource.release) {
          steps[index]!.releases.push(resource.release);
        }
      }

      return {
        /** Number of logical passes, including ones a dependency may skip at execution time. */
        passCount: steps.length,
        /** Runs in dependency order. Releases frame-local textures when their final readers finish encoding. */
        async run(context: Context, viewport: RenderClip, damage: RenderClip | undefined, profiler?: GraphProfiler) {
          if (damaged !== !!damage) {
            throw new Error('Render damage does not match the compiled graph plan.');
          }

          let index = 0;
          try {
            for (; index < steps.length; index++) {
              const { pass, releases } = steps[index]!;
              if (!pass.when || pass.when(context)) {
                const end = profiler?.start(pass.name);
                try {
                  const work = pass.run(context, pass.clip === 'damage' ? damage! : viewport);
                  if (work) {
                    await work;
                  }
                } finally {
                  end?.();
                }
              }

              for (const release of releases) {
                release(context);
              }
            }
          } finally {
            // A producer can acquire a texture before throwing, even if its reader never runs.
            for (; index < steps.length; index++) {
              for (const release of steps[index]!.releases) {
                release(context);
              }
            }
          }
        }
      };

      function requireResource(resource: Resource) {
        const producer = producers.get(resource);
        if (!producer || (producer.clip === 'damage' && !damaged)) {
          if (resources[resource].lifetime === 'transient') {
            throw new Error(`No active render pass produces transient resource ${resource}.`);
          }

          return;
        }

        if (live.has(producer)) {
          return;
        }

        live.add(producer);
        for (const input of producer.inputs) {
          requireResource(input);
        }
      }
    }
  };
}

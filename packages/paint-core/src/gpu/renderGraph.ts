import type { PassTiming } from './gpuTiming';

/** Rectangle in backing pixels, supplied to passes as their clip. */
export type RenderClip = { x: number; y: number; width: number; height: number };

/** An imported or retained value, or a value owned by one graph execution. */
export type GraphResource<Context> =
  | {
      lifetime: 'persistent';
      /** Whether a previous value is usable if the producer does not run. Imports default to valid. */
      valid?: (context: Context) => boolean;
    }
  | {
      lifetime: 'transient';
      /** Opens a resource scope before its producer runs. Its cleanup runs after the last use, including on error. */
      acquire?: (context: Context) => () => void;
    };

/** Scheduling tier for a ready pass. Dependencies always come first. */
export type RenderPriority = keyof typeof priority;

/** A pass produces a distinct version of each output. */
export type GraphPass<Context, Resource extends string> = {
  /** Name shown in timing samples. */
  name: string;
  /** Resources that must be available before this pass can run. */
  inputs: readonly Resource[];
  /** Resources made available to readers after successful execution. */
  outputs: readonly Resource[];
  /** Order among ready passes. Declaration order breaks ties. */
  priority: RenderPriority;
  /** Selects the clipping rectangle. A clean frame has only the viewport rectangle. */
  clip: 'damage' | 'viewport';
  /** Prunes the pass from clean frames. Independent of the clip setting. */
  damageOnly?: boolean;
  /** Tests state discovered during execution. Unavailable outputs also skip their readers. */
  when?: (context: Context) => boolean;
  /** Allows a frame budget to defer this pass. Its caller must keep pending work for a later execution. */
  deferrable?: boolean;
  /** Encodes the pass. The graph keeps its inputs live across any awaits. */
  run: (context: Context, clip: RenderClip) => void | Promise<void>;
};

/** Optional frame profiler. Starting and ending a pass may encode work in its command batch. */
export type GraphProfiler = { start: (pass: string) => () => void };

/** Resources read and produced by one pass, in execution order when collected. */
export type RenderGraphPass = Pick<GraphPass<unknown, string>, 'name' | 'inputs' | 'outputs'>;

/** The latest presented frame and the newest GPU sample resolved for a presented frame. */
export type RenderGraphSnapshot = {
  frame: number;
  timingsAvailable: boolean;
  /** True when timestamp queries are supported and the first readback is still pending. */
  pending: boolean;
  /** Frame measured in gpuPasses, which may precede frame while the GPU is still working. */
  gpuFrame: number | null;
  gpuPasses: PassTiming[] | null;
  /** Passes encoded for frame. GPU durations here are populated when gpuFrame equals frame. */
  passes: (RenderGraphPass & { gpuMs: number | null; cpuMs: number })[];
};

/**
 * Compiles reusable plans for the requested outputs and damage state of a frame. Plans choose the highest
 * priority ready pass, with declaration order breaking ties. The thumbnail tier is available to graph clients.
 * Paint's layer thumbnails read stored tiles and resample and encode PNGs on the runtime idle queue, outside the graph.
 */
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
    /** Plans only passes reachable from requested outputs, omitting damage-only passes on clean frames. */
    plan(outputs: readonly Resource[], damaged: boolean) {
      const live = new Set<GraphPass<Context, Resource>>();
      for (const output of outputs) {
        requireResource(output);
      }

      const pending = passes
        .filter((pass) => live.has(pass))
        .sort((a, b) => priority[a.priority] - priority[b.priority]);
      const ordered: GraphPass<Context, Resource>[] = [];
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
          if (resources[resource].lifetime === 'transient') {
            lastUse.set(resource, index);
          }
        }
      }

      const steps = ordered.map((pass) => ({ pass, releases: [] as Resource[] }));
      for (const [key, index] of lastUse) {
        steps[index]!.releases.push(key);
      }

      return {
        /** Maximum number of timed passes in this plan. */
        passCount: steps.length,
        /** Runs in dependency order and closes transient scopes when their final readers finish encoding. */
        async run(
          context: Context,
          viewport: RenderClip,
          damage: RenderClip | undefined,
          options?: {
            profiler?: GraphProfiler;
            /** Observes only passes that execute, in dependency order. */
            onPass?: (pass: RenderGraphPass) => void;
            /** Called immediately before a ready, deferrable pass. False leaves its work pending. */
            admit?: (pass: Pick<GraphPass<Context, Resource>, 'name' | 'priority'>) => boolean;
          }
        ) {
          if (damaged !== !!damage) {
            throw new Error('Render damage does not match the compiled graph plan.');
          }

          const produced = new Set<Resource>();
          const leases = new Map<Resource, () => void>();
          try {
            for (const { pass, releases } of steps) {
              if (
                pass.inputs.every(available) &&
                (!pass.when || pass.when(context)) &&
                (!pass.deferrable || options?.admit?.(pass) !== false)
              ) {
                for (const key of pass.outputs) {
                  const resource = resources[key];
                  if (resource.lifetime === 'transient' && resource.acquire) {
                    leases.set(key, resource.acquire(context));
                  }
                }

                options?.onPass?.(pass);
                const end = options?.profiler?.start(pass.name);
                try {
                  const work = pass.run(context, pass.clip === 'damage' ? damage ?? viewport : viewport);
                  if (work) {
                    await work;
                  }

                  for (const output of pass.outputs) {
                    produced.add(output);
                  }
                } finally {
                  end?.();
                }
              }

              for (const key of releases) {
                const release = leases.get(key);
                leases.delete(key);
                release?.();
              }
            }
          } finally {
            for (const release of leases.values()) {
              release();
            }
          }

          function available(key: Resource) {
            if (produced.has(key)) {
              return true;
            }

            const resource = resources[key];
            return resource.lifetime === 'persistent' && (resource.valid?.(context) ?? !producers.has(key));
          }
        }
      };

      function requireResource(resource: Resource) {
        const producer = producers.get(resource);
        if (!producer || (producer.damageOnly && !damaged) || live.has(producer)) {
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

/** Pools compatible textures for one target. A released texture may be reused by later commands in queue order. */
export function createTransientPool<T>(create: () => T, destroy: (resource: T) => void) {
  const free: T[] = [];
  const allocated = new Set<T>();
  let destroyed = false;

  return {
    /** Counts allocated textures, including those available for reuse. */
    size: () => allocated.size,
    /** Opens a scope shared by a producer and its readers. */
    open() {
      const inUse = new Set<T>();
      let peak = 0;

      return {
        /** Acquires a texture whose previous contents are undefined to the caller. */
        take() {
          if (destroyed) {
            throw new Error('The transient texture pool is destroyed.');
          }

          if (!free.length) {
            const resource = create();
            free.push(resource);
            allocated.add(resource);
          }

          const resource = free.pop()!;
          inUse.add(resource);
          peak = Math.max(peak, inUse.size);
          return resource;
        },
        /** Returns a texture after its last encoded reader within the scope. */
        release(resource: T) {
          if (inUse.delete(resource)) {
            recycle(resource);
          }
        },
        /** Highest number of simultaneous leases in this scope. */
        peak: () => peak,
        /** Returns all remaining textures, or destroys them if the target has closed. */
        close() {
          for (const resource of inUse) {
            recycle(resource);
          }

          inUse.clear();
        }
      };
    },
    /** Destroys idle textures immediately. Leased textures are destroyed as their scopes release them. */
    destroy() {
      destroyed = true;
      for (const resource of free.splice(0)) {
        dispose(resource);
      }
    }
  };

  function recycle(resource: T) {
    if (destroyed) {
      dispose(resource);
    } else {
      free.push(resource);
    }
  }

  function dispose(resource: T) {
    allocated.delete(resource);
    destroy(resource);
  }
}

/** Pairs presented graphs with asynchronous timing samples without rewinding either frame counter. */
export function createRenderGraphDiagnostics(timingsAvailable: boolean, publish: (snapshot: RenderGraphSnapshot) => void) {
  let latest: Pick<RenderGraphSnapshot, 'frame' | 'passes'>;
  let resolved: { frame: number; passes: PassTiming[] } | undefined;

  return {
    /** Publishes a presented graph and returns the callback for that frame's GPU readback. */
    present(frame: number, passes: RenderGraphPass[], timings: PassTiming[]) {
      latest = {
        frame,
        passes: timings.map(({ cpuMs, gpuMs }, index) => ({ ...passes[index]!, cpuMs, gpuMs }))
      };
      publishLatest();

      return (sample: PassTiming[]) => {
        if (resolved && resolved.frame >= frame) {
          return;
        }

        resolved = { frame, passes: sample };
        publishLatest();
      };
    }
  };

  function publishLatest() {
    const gpuFrame = resolved?.frame ?? null;
    const gpuPasses = resolved?.passes ?? null;
    const passes = gpuPasses && gpuFrame === latest.frame
      ? latest.passes.map((pass, index) => ({ ...pass, gpuMs: gpuPasses[index]!.gpuMs }))
      : latest.passes;
    publish({ ...latest, passes, timingsAvailable, pending: timingsAvailable && !resolved, gpuFrame, gpuPasses });
  }
}

const priority = {
  'interactive-stroke': 0,
  'viewport-present': 0,
  'virtual-page-refine': 1,
  'present-callback': 2,
  thumbnails: 3,
  readback: 4
} as const;

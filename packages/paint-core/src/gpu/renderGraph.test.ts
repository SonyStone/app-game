import { expect, it, vi } from 'vitest';
import { createRenderGraph, createTransientPool } from './renderGraph';

const viewport = { x: 0, y: 0, width: 32, height: 32 };
const damage = { x: 3, y: 5, width: 7, height: 9 };

it('orders reads after their producers and prunes unrequested and clean passes', async () => {
  const load = vi.fn();
  const blend = vi.fn();
  const present = vi.fn();
  const thumbnail = vi.fn();
  const graph = createRenderGraph(
    {
      pixels: { lifetime: 'persistent' },
      layer: { lifetime: 'transient' },
      artwork: { lifetime: 'persistent', valid: () => true },
      canvas: { lifetime: 'persistent' },
      thumbnail: { lifetime: 'persistent' }
    },
    [
      {
        name: 'present',
        inputs: ['artwork'],
        outputs: ['canvas'],
        priority: 'viewport-present',
        clip: 'viewport',
        run: present
      },
      {
        name: 'blend',
        inputs: ['layer'],
        outputs: ['artwork'],
        priority: 'interactive-stroke',
        clip: 'viewport',
        damageOnly: true,
        run: blend
      },
      {
        name: 'thumbnail',
        inputs: ['layer'],
        outputs: ['thumbnail'],
        priority: 'thumbnails',
        clip: 'damage',
        run: thumbnail
      },
      {
        name: 'load',
        inputs: ['pixels'],
        outputs: ['layer'],
        priority: 'virtual-page-refine',
        clip: 'damage',
        damageOnly: true,
        run: load
      }
    ]
  );

  const context = {};
  await graph.plan(['canvas'], true).run(context, viewport, damage);
  expect(load).toHaveBeenCalledExactlyOnceWith(context, damage);
  expect(blend).toHaveBeenCalledExactlyOnceWith(context, viewport);
  expect(present).toHaveBeenCalledExactlyOnceWith(context, viewport);
  expect(load.mock.invocationCallOrder[0]!).toBeLessThan(blend.mock.invocationCallOrder[0]!);
  expect(blend.mock.invocationCallOrder[0]!).toBeLessThan(present.mock.invocationCallOrder[0]!);
  expect(thumbnail).not.toHaveBeenCalled();

  await graph.plan(['canvas'], false).run(context, viewport, undefined);
  expect(present).toHaveBeenCalledTimes(2);
  expect(load).toHaveBeenCalledOnce();
  expect(blend).toHaveBeenCalledOnce();
});

it('runs the highest ready priority first and retains declaration order within a tier', async () => {
  const order: string[] = [];
  const resources = {
    readback: { lifetime: 'persistent' },
    thumbnail: { lifetime: 'persistent' },
    overview: { lifetime: 'persistent' },
    page: { lifetime: 'persistent' },
    canvas: { lifetime: 'persistent' },
    stroke: { lifetime: 'persistent' }
  } as const;
  const graph = createRenderGraph(resources, [
    {
      name: 'readback',
      inputs: [],
      outputs: ['readback'],
      priority: 'readback',
      clip: 'viewport',
      run: () => {
        order.push('readback');
      }
    },
    {
      name: 'thumbnail',
      inputs: [],
      outputs: ['thumbnail'],
      priority: 'thumbnails',
      clip: 'viewport',
      run: () => {
        order.push('thumbnail');
      }
    },
    {
      name: 'overview',
      inputs: [],
      outputs: ['overview'],
      priority: 'present-callback',
      clip: 'viewport',
      run: () => {
        order.push('overview');
      }
    },
    {
      name: 'page',
      inputs: [],
      outputs: ['page'],
      priority: 'virtual-page-refine',
      clip: 'viewport',
      run: () => {
        order.push('page');
      }
    },
    {
      name: 'canvas',
      inputs: [],
      outputs: ['canvas'],
      priority: 'viewport-present',
      clip: 'viewport',
      run: () => {
        order.push('canvas');
      }
    },
    {
      name: 'stroke',
      inputs: [],
      outputs: ['stroke'],
      priority: 'interactive-stroke',
      clip: 'viewport',
      run: () => {
        order.push('stroke');
      }
    }
  ]);

  await graph
    .plan(['stroke', 'canvas', 'page', 'overview', 'thumbnail', 'readback'], false)
    .run({}, viewport, undefined);

  expect(order).toEqual(['canvas', 'stroke', 'page', 'overview', 'thumbnail', 'readback']);
});

it('reconsiders higher priority readers as their producers finish', async () => {
  type Resource = 'copy' | 'canvas' | 'prepared' | 'thumbnail';
  const order: Resource[] = [];
  const graph = createRenderGraph<object, Resource>(
    {
      copy: { lifetime: 'transient' },
      canvas: { lifetime: 'transient' },
      prepared: { lifetime: 'transient' },
      thumbnail: { lifetime: 'transient' }
    },
    [
      { name: 'copy', inputs: [], outputs: ['copy'], priority: 'readback', clip: 'viewport', run: record('copy') },
      { name: 'present', inputs: ['prepared'], outputs: ['canvas'], priority: 'viewport-present', clip: 'viewport', run: record('canvas') },
      { name: 'thumbnail', inputs: [], outputs: ['thumbnail'], priority: 'thumbnails', clip: 'viewport', run: record('thumbnail') },
      { name: 'prepare', inputs: [], outputs: ['prepared'], priority: 'virtual-page-refine', clip: 'viewport', run: record('prepared') }
    ]
  );

  await graph.plan(['copy', 'canvas', 'thumbnail'], false).run({}, viewport, undefined);
  expect(order).toEqual(['prepared', 'canvas', 'thumbnail', 'copy']);

  function record(resource: Resource) {
    return () => {
      order.push(resource);
    };
  }
});

it.each([false, true])('reuses a texture only after its last reader or failed execution (%s)', async (fail) => {
  const create = vi.fn(() => ({}));
  const destroy = vi.fn();
  const pool = createTransientPool(create, destroy);
  type Frame = { texture?: object; events: string[] };
  const graph = createRenderGraph<Frame, 'texture' | 'canvas' | 'copy' | 'result'>(
    {
      texture: {
        lifetime: 'transient',
        acquire(frame) {
          const scope = pool.open();
          frame.texture = scope.take();
          return () => {
            scope.close();
            frame.texture = undefined;
            frame.events.push('release');
          };
        }
      },
      canvas: { lifetime: 'persistent' },
      copy: { lifetime: 'persistent' },
      result: { lifetime: 'persistent' }
    },
    [
      {
        name: 'allocate',
        inputs: [],
        outputs: ['texture'],
        priority: 'viewport-present',
        clip: 'viewport',
        run: () => {}
      },
      {
        name: 'present',
        inputs: ['texture'],
        outputs: ['canvas'],
        priority: 'viewport-present',
        clip: 'viewport',
        run(frame) {
          expect(frame.texture).toBeDefined();
          const overlapping = pool.open();
          expect(overlapping.take()).not.toBe(frame.texture);
          overlapping.close();
          frame.events.push('present');
        }
      },
      {
        name: 'copy',
        inputs: ['texture'],
        outputs: ['copy'],
        priority: 'readback',
        clip: 'viewport',
        async run(frame) {
          expect(frame.texture).toBeDefined();
          frame.events.push('copy');
          if (fail) {
            throw new Error('copy failed');
          }
        }
      },
      {
        name: 'deliver',
        inputs: ['canvas', 'copy'],
        outputs: ['result'],
        priority: 'readback',
        clip: 'viewport',
        run(frame) {
          expect(frame.texture).toBeUndefined();
          const next = pool.open();
          expect(next.take()).toBe(create.mock.results[0]?.value);
          next.close();
          frame.events.push('deliver');
        }
      }
    ]
  );

  const frame: Frame = { events: [] };
  const run = graph.plan(['result'], false).run(frame, viewport, undefined);
  if (fail) {
    await expect(run).rejects.toThrow('copy failed');
  } else {
    await run;
  }

  expect(frame.events).toEqual(fail ? ['present', 'copy', 'release'] : ['present', 'copy', 'release', 'deliver']);
  const next = pool.open();
  expect(next.take()).toBe(create.mock.results[0]?.value);
  next.close();
  expect(create).toHaveBeenCalledTimes(2);
  expect(destroy).not.toHaveBeenCalled();
  pool.destroy();
  expect(destroy).toHaveBeenCalledTimes(2);
});

it('destroys free textures at teardown and leased textures when their scopes close', () => {
  let nextId = 0;
  const destroy = vi.fn();
  const pool = createTransientPool(() => ({ id: nextId++ }), destroy);
  const scope = pool.open();
  const idle = scope.take();
  const leased = scope.take();
  const released = scope.take();
  scope.release(idle);

  pool.destroy();
  expect(destroy.mock.calls).toEqual([[idle]]);
  expect(pool.size()).toBe(2);
  expect(() => scope.take()).toThrow('The transient texture pool is destroyed.');

  scope.release(released);
  scope.close();
  scope.close();
  pool.destroy();
  expect(destroy.mock.calls).toEqual([[idle], [released], [leased]]);
  expect(pool.size()).toBe(0);
});

it.each(['skipped', 'pruned'])('skips readers of a %s producer unless its persistent output is valid', async (mode) => {
  type Frame = { cached: boolean };
  const produce = vi.fn();
  const blend = vi.fn();
  const present = vi.fn();
  const useCache = vi.fn();
  const graph = createRenderGraph<Frame, 'pixels' | 'cached' | 'blended' | 'canvas' | 'overview'>(
    {
      pixels: { lifetime: 'transient' },
      cached: { lifetime: 'persistent', valid: (frame) => frame.cached },
      blended: { lifetime: 'transient' },
      canvas: { lifetime: 'transient' },
      overview: { lifetime: 'transient' }
    },
    [
      {
        name: 'produce',
        inputs: [],
        outputs: ['pixels', 'cached'],
        priority: 'interactive-stroke',
        clip: 'viewport',
        damageOnly: true,
        when: () => false,
        run: produce
      },
      {
        name: 'blend',
        inputs: ['pixels'],
        outputs: ['blended'],
        priority: 'interactive-stroke',
        clip: 'damage',
        run: blend
      },
      {
        name: 'present',
        inputs: ['blended'],
        outputs: ['canvas'],
        priority: 'viewport-present',
        clip: 'viewport',
        run: present
      },
      {
        name: 'overview',
        inputs: ['cached'],
        outputs: ['overview'],
        priority: 'present-callback',
        clip: 'damage',
        run: useCache
      }
    ]
  );

  const frameDamage = mode === 'skipped' ? damage : undefined;
  const plan = graph.plan(['canvas', 'overview'], !!frameDamage);
  await plan.run({ cached: false }, viewport, frameDamage);
  expect(useCache).not.toHaveBeenCalled();
  await plan.run({ cached: true }, viewport, frameDamage);
  expect(useCache).toHaveBeenCalledExactlyOnceWith({ cached: true }, frameDamage ?? viewport);
  expect(produce).not.toHaveBeenCalled();
  expect(blend).not.toHaveBeenCalled();
  expect(present).not.toHaveBeenCalled();
});

it('admits ready optional work against the frame budget and retries pending work in the next plan run', async () => {
  const scheduled: string[] = [];
  let pending = true;
  const graph = createRenderGraph(
    { canvas: { lifetime: 'transient' }, page: { lifetime: 'transient' }, copy: { lifetime: 'transient' } },
    [
      {
        name: 'copy',
        inputs: ['page'],
        outputs: ['copy'],
        priority: 'readback',
        clip: 'viewport',
        run: () => {
          scheduled.push('copy');
        }
      },
      {
        name: 'refine',
        inputs: [],
        outputs: ['page'],
        priority: 'virtual-page-refine',
        clip: 'viewport',
        when: () => pending,
        deferrable: true,
        run: () => {
          scheduled.push('refine');
          pending = false;
        }
      },
      {
        name: 'present',
        inputs: [],
        outputs: ['canvas'],
        priority: 'viewport-present',
        clip: 'viewport',
        run: () => {
          scheduled.push('present');
        }
      }
    ]
  );
  const plan = graph.plan(['canvas', 'copy'], false);
  const admit = vi.fn(() => false);

  await plan.run({}, viewport, undefined, { admit });
  expect(admit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ priority: 'virtual-page-refine' }));
  expect(scheduled).toEqual(['present']);
  expect(pending).toBe(true);

  await plan.run({}, viewport, undefined, { admit: () => true });
  expect(scheduled).toEqual(['present', 'present', 'refine', 'copy']);
  expect(pending).toBe(false);
});

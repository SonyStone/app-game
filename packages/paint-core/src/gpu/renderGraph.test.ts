import { expect, it, vi } from 'vitest';
import { createRenderGraph } from './renderGraph';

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
      artwork: { lifetime: 'persistent' },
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
        clip: 'damage',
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
        run: load
      }
    ]
  );

  const context = {};
  await graph.plan(['canvas'], true).run(context, viewport, damage);
  expect(load).toHaveBeenCalledExactlyOnceWith(context, damage);
  expect(blend).toHaveBeenCalledExactlyOnceWith(context, damage);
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
      priority: 'overview-lod',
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

it.each([false, true])('releases a transient after its final reader, even on failure (%s)', async (fail) => {
  type Frame = { texture?: object; events: string[] };
  const graph = createRenderGraph<Frame, 'texture' | 'canvas' | 'copy' | 'result'>(
    {
      texture: {
        lifetime: 'transient',
        release: (frame) => {
          expect(frame.texture).toBeDefined();
          frame.texture = undefined;
          frame.events.push('release');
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
        run(frame) {
          frame.texture = {};
        }
      },
      {
        name: 'present',
        inputs: ['texture'],
        outputs: ['canvas'],
        priority: 'viewport-present',
        clip: 'viewport',
        run(frame) {
          expect(frame.texture).toBeDefined();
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
});

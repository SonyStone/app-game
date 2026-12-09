import { commandBatch } from '@app-game/abr-paint/gpu/commandBatch';
import { afterEach, expect, it, vi } from 'vitest';
import { createGpuTimer, timingFeatures } from './gpuTiming';

afterEach(() => vi.unstubAllGlobals());

it('requests timestamps only on an adapter that advertises the feature', () => {
  expect(timingFeatures({ features: new Set<GPUFeatureName>() })).toEqual([]);
  expect(timingFeatures({ features: new Set<GPUFeatureName>(['timestamp-query']) })).toEqual(['timestamp-query']);
});

it('resolves GPU timings after submission without waiting or reusing a pending buffer', async () => {
  const { device, submit, reads, resolveQuerySet, createQuerySet } = fakeDevice();
  const publish = vi.fn();
  const timer = createGpuTimer(device, 1, publish);
  const first = encodeFrame();
  expect(reads[0]?.mapAsync).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  expect(publish).toHaveBeenCalledExactlyOnceWith([{ pass: 'resolve', gpuMs: null, cpuMs: expect.any(Number) }]);

  first.flush();
  expect(reads[0]?.mapAsync).toHaveBeenCalledOnce();
  expect(submit.mock.invocationCallOrder[0]!).toBeLessThan(reads[0]!.mapAsync.mock.invocationCallOrder[0]!);
  expect(resolveQuerySet).toHaveBeenCalledWith(expect.anything(), 0, 2, expect.anything(), 0);

  encodeFrame().flush();
  expect(createQuerySet).toHaveBeenCalledTimes(2);
  expect(reads[1]?.mapAsync).toHaveBeenCalledOnce();
  reads[1]!.resolve();
  await vi.waitFor(() =>
    expect(publish).toHaveBeenLastCalledWith([{ pass: 'resolve', gpuMs: 1.5, cpuMs: expect.any(Number) }])
  );

  const calls = publish.mock.calls.length;
  reads[0]!.resolve();
  await vi.waitFor(() => expect(reads[0]!.unmap).toHaveBeenCalledOnce());
  expect(publish).toHaveBeenCalledTimes(calls);
  timer.destroy();
  expect(reads[0]?.destroy).toHaveBeenCalledOnce();
  expect(reads[1]?.destroy).toHaveBeenCalledOnce();

  function encodeFrame() {
    const frame = commandBatch(device);
    const profile = timer.begin(frame);
    profile.start('resolve')();
    profile.finish();
    return frame;
  }
});

it('releases an encoding slot only after submission when profiling is disabled mid-frame', () => {
  const { device, reads, submit } = fakeDevice();
  const publish = vi.fn();
  const timer = createGpuTimer(device, 1, publish);
  const frame = commandBatch(device);
  const profile = timer.begin(frame);
  const end = profile.start('compose');
  timer.destroy();
  expect(reads[0]?.destroy).not.toHaveBeenCalled();

  end();
  profile.finish();
  frame.flush();
  expect(reads[0]?.destroy).toHaveBeenCalledOnce();
  expect(submit.mock.invocationCallOrder[0]!).toBeLessThan(reads[0]!.destroy.mock.invocationCallOrder[0]!);
  expect(reads[0]?.mapAsync).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});

it('publishes resolved GPU timings even after newer frames overflow the ring', async () => {
  const { device, reads, createQuerySet } = fakeDevice();
  const publish = vi.fn();
  const timer = createGpuTimer(device, 1, publish);
  for (const pass of ['first', 'second', 'third', 'overflow', 'overflow']) {
    const frame = commandBatch(device);
    const profile = timer.begin(frame);
    profile.start(pass)();
    profile.finish();
    frame.flush();
  }

  expect(createQuerySet).toHaveBeenCalledTimes(3);
  expect(publish).toHaveBeenCalledExactlyOnceWith([{ pass: 'first', gpuMs: null, cpuMs: expect.any(Number) }]);

  reads[0]!.resolve();
  await vi.waitFor(() =>
    expect(publish).toHaveBeenLastCalledWith([{ pass: 'first', gpuMs: 1.5, cpuMs: expect.any(Number) }])
  );

  reads[2]!.resolve();
  await vi.waitFor(() =>
    expect(publish).toHaveBeenLastCalledWith([{ pass: 'third', gpuMs: 1.5, cpuMs: expect.any(Number) }])
  );
  timer.destroy();
});

/** Minimal GPU double with explicit, independently controlled readback mappings. */
function fakeDevice() {
  vi.stubGlobal('GPUBufferUsage', { QUERY_RESOLVE: 1, COPY_SRC: 2, MAP_READ: 4, COPY_DST: 8 });
  vi.stubGlobal('GPUMapMode', { READ: 1 });
  vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 1 });
  const submit = vi.fn();
  const createQuerySet = vi.fn(() => ({ destroy: vi.fn() }));
  const resolveQuerySet = vi.fn();
  const reads: ReturnType<typeof readBuffer>[] = [];
  const device = {
    features: new Set(['timestamp-query']),
    queue: { submit },
    createQuerySet,
    createTexture: () => ({ createView: () => ({}), destroy: vi.fn() }),
    createBuffer({ usage }: GPUBufferDescriptor) {
      if (usage & GPUBufferUsage.MAP_READ) {
        const read = readBuffer();
        reads.push(read);
        return read;
      }

      return { destroy: vi.fn() };
    },
    createCommandEncoder: () => ({
      finish: () => ({}),
      beginRenderPass: () => ({ end() {} }),
      resolveQuerySet,
      copyBufferToBuffer: vi.fn()
    })
  } as unknown as GPUDevice;

  return { device, submit, reads, resolveQuerySet, createQuerySet };

  function readBuffer() {
    let resolve!: () => void;
    const mapped = new Promise<void>((finish) => {
      resolve = finish;
    });
    return {
      resolve,
      destroy: vi.fn(),
      mapAsync: vi.fn(() => mapped),
      getMappedRange: () => BigUint64Array.of(100n, 1_500_100n).buffer,
      unmap: vi.fn()
    };
  }
}

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { detectHalfRounding } from './halfRounding';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 16, COPY_SRC: 1 });
  vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8, MAP_READ: 1 });
  vi.stubGlobal('GPUMapMode', { READ: 1 });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('rejects and releases its resources when the readback never maps', async () => {
  const fake = fakeDevice(() => new Promise<void>(() => {}));
  const measured = detectHalfRounding(fake.device, 50);
  const outcome = expect(measured).rejects.toThrow('over 50 ms');

  await vi.advanceTimersByTimeAsync(50);
  await outcome;
  expect(fake.destroyed).toBe(3);
});

it('reads the rounding a mapped readback reports', async () => {
  const { device } = fakeDevice(async () => {}, 0x3c00);

  await expect(detectHalfRounding(device, 50)).resolves.toBe('toward-zero');
});

/** The device calls `detectHalfRounding` makes, with a readback that maps by `map` and holds `red` half-float bits. */
function fakeDevice(map: () => Promise<void>, red = 0x3c01) {
  let destroyed = 0;
  const destroy = () => {
    destroyed++;
  };
  const pass = { setPipeline() {}, setBindGroup() {}, draw() {}, end() {} };
  const device = {
    createTexture: () => ({ createView: () => ({}), destroy }),
    createBuffer: () => ({
      destroy,
      mapAsync: map,
      getMappedRange: () => new Uint16Array([red, 0, 0, 0]).buffer,
      unmap() {}
    }),
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({ beginRenderPass: () => pass, copyTextureToBuffer() {}, finish: () => ({}) }),
    queue: { writeBuffer() {}, submit() {} }
  } as unknown as GPUDevice;

  return {
    device,
    get destroyed() {
      return destroyed;
    }
  };
}

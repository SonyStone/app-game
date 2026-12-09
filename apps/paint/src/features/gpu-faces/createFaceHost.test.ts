// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js';
import tgpu from 'typegpu';
import { afterEach, expect, it, vi } from 'vitest';
import type { FaceMode } from '../developer/createDeveloperSettings';
import { createFaceHost, type FaceLayout } from './createFaceHost';
import { defineFaceRecipe } from './defineFaceRecipe';
import { faceRect } from './faceRect';

vi.mock('typegpu', () => ({ default: { initFromDevice: vi.fn() } }));
vi.mock('./faceRecipes', () => ({ faceRecipes: [] }));

const owners: (() => void)[] = [];
afterEach(() => {
  owners.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('rounds both edges in backing pixels and culls faces that would clip the overlay', () => {
  const viewport = { width: 200, height: 100 };
  const bounds = { left: 10.4, top: 8.2, right: 30.8, bottom: 20.7 };
  expect(faceRect(bounds, viewport, 1.5, true)).toEqual({ x: 16, y: 12, width: 30, height: 19 });
  expect(faceRect(bounds, viewport, 1.5, false)).toEqual({ x: 0, y: 0, width: 30, height: 19 });
  expect(faceRect({ ...bounds, left: -3 }, viewport, 1, true)).toBeUndefined();
  expect(faceRect({ ...bounds, left: -3 }, viewport, 1, false)).toEqual({ x: 0, y: 0, width: 34, height: 13 });
  expect(faceRect({ ...bounds, top: -20, bottom: -1 }, viewport, 1, false)).toBeUndefined();
});

it('creates no device in DOM mode and reuses its device when moving faces to the overlay', async () => {
  const { owner, anchor, canvasContext, requestDevice, first, draw } = setup();
  expect(requestDevice).not.toHaveBeenCalled();
  expect(anchor.querySelector('canvas')).toBeNull();

  owner.setMode('gpu-canvas');
  await settle();
  const canvas = anchor.querySelector('canvas');
  expect(canvas).toMatchObject({ width: 24, height: 12 });
  expect(draw).toHaveBeenCalledOnce();
  expect(canvasContext.configure).toHaveBeenCalledWith({ device: first.device, format: 'bgra8unorm', alphaMode: 'premultiplied' });

  owner.setMode('gpu-overlay');
  flush();
  owner.host.update(layout(document.body, { overlay: true }));
  expect(canvas?.isConnected).toBe(false);
  expect(document.body.querySelector('canvas[data-gpu-faces="overlay"]')).toBeInstanceOf(HTMLCanvasElement);
  expect(requestDevice).toHaveBeenCalledOnce();

  owner.setMode('dom');
  await settle();
  expect(document.body.querySelector('canvas[data-gpu-faces]')).toBeNull();
  expect(canvasContext.unconfigure).toHaveBeenCalledTimes(2);
  expect(first.device.destroy).toHaveBeenCalledOnce();
});

it('recreates on device loss and disposes each source, target and pending draw once', async () => {
  const { owner, anchor, canvasContext, first, second, prepare, source, notify, stop } = setup({ live: true });
  owner.setMode('gpu-canvas');
  await settle();
  const previous = anchor.querySelector('canvas');
  notify(source);
  expect(vi.getTimerCount()).toBe(1);
  first.lose({ reason: 'unknown', message: 'Device lost' });
  await settle();
  expect(first.device.destroy).toHaveBeenCalledOnce();
  expect(previous?.isConnected).toBe(false);
  expect(anchor.querySelector('canvas')).not.toBeNull();
  expect(canvasContext.configure).toHaveBeenLastCalledWith(expect.objectContaining({ device: second.device }));
  expect(prepare).toHaveBeenCalledTimes(2);
  expect(first.device.queue.submit).toHaveBeenCalledOnce();
  expect(first.texture.destroy).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();

  owner.dispose();
  expect(second.device.destroy).toHaveBeenCalledOnce();
  expect(canvasContext.unconfigure).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
  expect(anchor.querySelector('canvas')).toBeNull();
});

it('coalesces new presentations at 15 Hz and releases the sample when the last live face is removed', async () => {
  const { owner, anchor, source, first, notify, stop } = setup({ live: true });
  owner.setMode('gpu-canvas');
  await settle();
  expect(first.device.queue.copyExternalImageToTexture).toHaveBeenCalledOnce();
  expect(owner.context2d.drawImage).toHaveBeenCalledWith(source, 0, 0, 24, 12);
  expect(first.device.queue.copyExternalImageToTexture).toHaveBeenCalledWith(
    { source: expect.any(HTMLCanvasElement) }, { texture: first.texture, premultipliedAlpha: true }, { width: 24, height: 12 }
  );

  expect(vi.getTimerCount()).toBe(0);
  owner.host.update(layout(anchor, { signature: 'moved' }));
  await vi.advanceTimersByTimeAsync(100);
  expect(first.device.queue.copyExternalImageToTexture).toHaveBeenCalledOnce();

  notify(source);
  await vi.advanceTimersByTimeAsync(20);
  expect(first.device.queue.copyExternalImageToTexture).toHaveBeenCalledTimes(2);
  notify(source);
  notify(source);
  await vi.advanceTimersByTimeAsync(45);
  expect(first.device.queue.copyExternalImageToTexture).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(35);
  expect(first.device.queue.copyExternalImageToTexture).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);

  owner.host.update(new Map());
  expect(anchor.querySelector('canvas')).toBeNull();
  expect(first.texture.destroy).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledExactlyOnceWith(source);
  notify(source);
  expect(vi.getTimerCount()).toBe(0);
  expect(first.device.queue.copyExternalImageToTexture).toHaveBeenCalledTimes(3);

  owner.host.update(layout(anchor));
  await settle();
  expect(first.device.queue.copyExternalImageToTexture).toHaveBeenCalledTimes(4);
  notify(source);
  await vi.advanceTimersByTimeAsync(70);
  expect(first.device.queue.copyExternalImageToTexture).toHaveBeenCalledTimes(5);
});

it('draws dirty layout immediately even with a trailing overview upload scheduled', async () => {
  const { owner, anchor, source, first, notify } = setup({ live: true });
  const { copyExternalImageToTexture, submit } = first.device.queue;
  owner.setMode('gpu-overlay');
  await settle();

  notify(source);
  owner.host.update(layout(anchor, { signature: 'moved' }));
  await vi.advanceTimersByTimeAsync(1);
  expect(submit).toHaveBeenCalledTimes(2);
  expect(copyExternalImageToTexture).toHaveBeenCalledOnce();

  await vi.advanceTimersByTimeAsync(70);
  expect(submit).toHaveBeenCalledTimes(3);
  expect(copyExternalImageToTexture).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it('runs an urgent layout update during retry backoff and restores the retry budget after drawing', async () => {
  const { owner, anchor, first } = setup();
  const { submit } = first.device.queue;
  const error = new Error('submit');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  submit.mockImplementationOnce(() => { throw error; });
  owner.setMode('gpu-overlay');
  await settle();
  expect(submit).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(1);

  owner.host.update(layout(anchor, { signature: 'moved' }));
  await vi.advanceTimersByTimeAsync(1);
  expect(submit).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);

  submit.mockImplementationOnce(() => { throw error; });
  owner.host.update(layout(anchor, { signature: 'moved again' }));
  await vi.advanceTimersByTimeAsync(80);
  expect(submit).toHaveBeenCalledTimes(4);
  expect(vi.getTimerCount()).toBe(0);
});

it('pauses pending work while hidden and resumes with the replacement canvas', async () => {
  const { owner, anchor, source, first, notify } = setup({ live: true });
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  owner.setMode('gpu-canvas');
  await settle();
  const { copyExternalImageToTexture, submit } = first.device.queue;
  notify(source);

  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  const replacement = document.createElement('canvas');
  document.body.append(replacement);
  owner.setSource(replacement);
  flush();
  notify(replacement);
  owner.host.update(layout(anchor, { signature: 'moved' }));
  await vi.advanceTimersByTimeAsync(200);
  expect(vi.getTimerCount()).toBe(0);
  expect(copyExternalImageToTexture).toHaveBeenCalledOnce();
  expect(submit).toHaveBeenCalledOnce();

  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  await settle();
  expect(copyExternalImageToTexture).toHaveBeenCalledTimes(2);
  expect(owner.context2d.drawImage).toHaveBeenLastCalledWith(replacement, 0, 0, 24, 12);
  notify(source);
  expect(vi.getTimerCount()).toBe(0);
});

it('recovers from a synchronous configure error during initialization and cleans up the next canvas', async () => {
  const { owner, anchor, canvasContext } = setup();
  const error = new Error('configure');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  canvasContext.configure.mockImplementationOnce(() => { throw error; });
  owner.setMode('gpu-canvas');
  await settle();
  expect(warn).toHaveBeenCalledWith('Could not present GPU faces.', error);
  expect(anchor.querySelector('canvas')).toBeNull();

  owner.host.update(layout(anchor));
  await settle();
  expect(anchor.querySelector('canvas')).not.toBeNull();
  owner.dispose();
  expect(anchor.querySelector('canvas')).toBeNull();
});

it.each(['createCommandEncoder', 'getCurrentTexture', 'submit'] as const)(
  'reports a synchronous %s error and retries the pending draw', async (method) => {
    const { owner, canvasContext, source, first, notify } = setup({ live: true });
    const mocks = { ...canvasContext, ...first.device, ...first.device.queue };
    const error = new Error(method);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks[method].mockImplementationOnce(() => { throw error; });
    owner.setMode('gpu-canvas');
    await settle();
    expect(warn).toHaveBeenCalledWith('Could not present GPU faces.', error);
    await vi.advanceTimersByTimeAsync(100);
    expect(mocks[method]).toHaveBeenCalledTimes(2);
    const { copyExternalImageToTexture } = first.device.queue;
    expect(copyExternalImageToTexture).toHaveBeenCalledOnce();

    notify(source);
    await settle();
    expect(copyExternalImageToTexture).toHaveBeenCalledTimes(2);
  }
);

it('skips invalid rectangles before binding or issuing GPU viewport and scissor calls', async () => {
  const { owner, anchor, first, draw } = setup();
  const valid = { recipe: 'test-face', props: undefined, x: 11, y: 5, width: 13, height: 7 };
  const invalid = [
    { x: -1 }, { y: -1 }, { x: 0.5 }, { y: Infinity }, { x: Number.MAX_SAFE_INTEGER + 1 },
    { x: 12 }, { y: 6 }, { width: 0 }, { height: -1 }, { width: 1.5 }, { height: NaN }
  ];
  owner.host.update(layout(anchor, { faces: [...invalid.map((rect) => ({ ...valid, ...rect })), valid] }));
  owner.setMode('gpu-canvas');
  await settle();
  expect(draw).toHaveBeenCalledOnce();
  expect(first.pass.setViewport.mock.calls).toEqual([[11, 5, 13, 7, 0, 1]]);
  expect(first.pass.setScissorRect.mock.calls).toEqual([[11, 5, 13, 7]]);
});

function setup({ live = false } = {}) {
  vi.useFakeTimers();
  const canvasContext = { configure: vi.fn(), unconfigure: vi.fn(), getCurrentTexture: vi.fn(() => ({ createView: vi.fn() })) };
  const context2d = { drawImage: vi.fn(), clearRect: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((kind: string) =>
    (kind === '2d' ? context2d : canvasContext) as unknown as GPUCanvasContext
  );
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16 });
  const first = fakeDevice();
  const second = fakeDevice();
  const requestDevice = vi.fn().mockResolvedValueOnce(first.device).mockResolvedValueOnce(second.device);
  vi.stubGlobal('navigator', { gpu: {
    getPreferredCanvasFormat: () => 'bgra8unorm',
    requestAdapter: async () => ({ limits: { maxBufferSize: 2 ** 30 }, requestDevice })
  } });
  vi.mocked(tgpu.initFromDevice).mockReturnValue({ destroy: vi.fn() } as unknown as ReturnType<typeof tgpu.initFromDevice>);
  const anchor = document.createElement('span');
  const source = document.createElement('canvas');
  document.body.append(anchor, source);
  const draw = vi.fn();
  const prepare = vi.fn(() => draw);
  const recipe = defineFaceRecipe({ id: 'test-face', live, parse: () => undefined, prepare });
  const observers = new Map<HTMLCanvasElement, () => void>();
  const stop = vi.fn((canvas: HTMLCanvasElement) => observers.delete(canvas));
  const owner = createRoot((dispose) => {
    owners.push(dispose);
    const [mode, setMode] = createSignal<FaceMode>('dom');
    const [currentSource, setSource] = createSignal(source);
    const host = createFaceHost({
      mode, source: currentSource, recipes: [recipe],
      observeSource(canvas, notify) {
        observers.set(canvas, () => notify(canvas));
        notify(canvas);
        return { stop: () => stop(canvas) };
      }
    });
    host.update(layout(anchor));
    flush();
    return { host, setMode, setSource, dispose, context2d };
  });

  return { owner, anchor, source, canvasContext, requestDevice, first, second, draw, prepare, stop,
    notify: (canvas: HTMLCanvasElement) => observers.get(canvas)?.() };
}

function layout(anchor: HTMLElement, overrides?: Partial<FaceLayout>): ReadonlyMap<HTMLElement, FaceLayout> {
  return new Map([[anchor, {
    width: 24, height: 12, overlay: false, signature: 'test-face',
    faces: [{ recipe: 'test-face', props: undefined, x: 0, y: 0, width: 24, height: 12 }], ...overrides
  }]]);
}

function fakeDevice() {
  const loss = Promise.withResolvers<Pick<GPUDeviceLostInfo, 'reason' | 'message'>>();
  const pass = { setViewport: vi.fn(), setScissorRect: vi.fn(), end: vi.fn() };
  const texture = { width: 24, height: 12, createView: vi.fn(() => ({})), destroy: vi.fn() };
  const device = Object.assign(new EventTarget(), {
    destroy: vi.fn(), lost: loss.promise, limits: { maxTextureDimension2D: 4096 },
    queue: { submit: vi.fn(), copyExternalImageToTexture: vi.fn() },
    createTexture: vi.fn(() => texture),
    createCommandEncoder: vi.fn(() => ({ beginRenderPass: () => pass, finish: vi.fn() }))
  });

  return { device, pass, texture, lose: loss.resolve };
}

async function settle() {
  flush();
  await vi.advanceTimersByTimeAsync(20);
  flush();
}

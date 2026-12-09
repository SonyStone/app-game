// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js';
import tgpu from 'typegpu';
import { afterEach, expect, it, vi } from 'vitest';
import type { FaceMode } from '../developer/createDeveloperSettings';
import { createFaceHost } from './createFaceHost';
import { defineFaceRecipe } from './defineFaceRecipe';
import { faceRect } from './faceRect';

vi.mock('typegpu', () => ({ default: { initFromDevice: vi.fn() } }));
vi.mock('./faceRecipes', () => ({ faceRecipes: [] }));

const owners: (() => void)[] = [];
afterEach(() => {
  owners.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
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
  owner.host.update(layout(document.body), true);
  expect(canvas?.isConnected).toBe(false);
  expect(document.body.querySelector('canvas[data-gpu-faces="overlay"]')).toBeInstanceOf(HTMLCanvasElement);
  expect(requestDevice).toHaveBeenCalledOnce();

  owner.setMode('dom');
  await settle();
  expect(document.body.querySelector('canvas[data-gpu-faces]')).toBeNull();
  expect(canvasContext.unconfigure).toHaveBeenCalledTimes(2);
  expect(first.device.destroy).toHaveBeenCalledOnce();
});

it('recreates the canvas and recipe on device loss and releases them on owner disposal', async () => {
  const { owner, anchor, canvasContext, first, second, prepare } = setup();
  owner.setMode('gpu-canvas');
  await settle();
  const previous = anchor.querySelector('canvas');
  first.lose({ reason: 'unknown', message: 'Device lost' });
  await settle();
  expect(first.device.destroy).toHaveBeenCalledOnce();
  expect(previous?.isConnected).toBe(false);
  expect(anchor.querySelector('canvas')).not.toBeNull();
  expect(canvasContext.configure).toHaveBeenLastCalledWith(expect.objectContaining({ device: second.device }));
  expect(prepare).toHaveBeenCalledTimes(2);

  owner.dispose();
  expect(second.device.destroy).toHaveBeenCalledOnce();
  expect(canvasContext.unconfigure).toHaveBeenCalledTimes(2);
  expect(anchor.querySelector('canvas')).toBeNull();
});

it('samples the displayed canvas on the face device only while a live face is present', async () => {
  const { owner, anchor, source, first, runFrame } = setup({ live: true });
  owner.setMode('gpu-canvas');
  await settle();
  expect(first.device.queue.copyExternalImageToTexture).toHaveBeenCalledOnce();
  expect(owner.context2d.drawImage).toHaveBeenCalledWith(source, 0, 0, 24, 12);
  expect(first.device.queue.copyExternalImageToTexture).toHaveBeenCalledWith(
    { source: expect.any(HTMLCanvasElement) }, { texture: first.texture, premultipliedAlpha: true }, { width: 24, height: 12 }
  );

  const start = performance.now();
  runFrame(start);
  expect(first.device.queue.copyExternalImageToTexture).toHaveBeenCalledOnce();
  runFrame(start + 100);
  expect(first.device.queue.copyExternalImageToTexture).toHaveBeenCalledTimes(2);

  owner.host.update(new Map(), false);
  expect(anchor.querySelector('canvas')).toBeNull();
  expect(first.texture.destroy).toHaveBeenCalledOnce();
  expect(runFrame(start + 200)).toBe(0);
});

function setup({ live = false } = {}) {
  const canvasContext = { configure: vi.fn(), unconfigure: vi.fn(), getCurrentTexture: () => ({ createView: vi.fn() }) };
  const context2d = { drawImage: vi.fn(), clearRect: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((kind: string) =>
    (kind === '2d' ? context2d : canvasContext) as unknown as GPUCanvasContext
  );
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16 });
  const frames = new Map<number, FrameRequestCallback>();
  let sequence = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++sequence, callback);
    return sequence;
  });
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => frames.delete(frame));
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
  const owner = createRoot((dispose) => {
    owners.push(dispose);
    const [mode, setMode] = createSignal<FaceMode>('dom');
    const host = createFaceHost({ mode, source: () => source, recipes: [recipe] });
    host.update(layout(anchor), false);
    flush();
    return { host, setMode, dispose, context2d };
  });

  return { owner, anchor, source, canvasContext, requestDevice, first, second, draw, prepare, runFrame };

  function runFrame(time: number) {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(time));
    return pending.length;
  }
}

function layout(anchor: HTMLElement) {
  return new Map([[anchor, {
    width: 24, height: 12, signature: 'test-face',
    faces: [{ recipe: 'test-face', props: undefined, x: 0, y: 0, width: 24, height: 12 }]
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
    createCommandEncoder: () => ({ beginRenderPass: () => pass, finish: vi.fn() })
  });

  return { device, texture, lose: loss.resolve };
}

async function settle() {
  flush();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  flush();
}

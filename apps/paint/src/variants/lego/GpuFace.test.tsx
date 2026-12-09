// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { flush, Show, createSignal } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import type { FaceMode } from '../../features/developer/createDeveloperSettings';
import { createFaceBoard, FaceBoardContext, GpuFace } from './GpuFace';

const update = vi.hoisted(() => vi.fn());
vi.mock('../../features/gpu-faces/createFaceHost', () => ({ createFaceHost: () => ({ update }) }));

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  update.mockClear();
});

it('coalesces anchor visibility, resize, and explicit invalidation, then detaches on unmount', () => {
  const host = document.createElement('div');
  document.body.append(host);
  const frames = new Map<number, FrameRequestCallback>();
  let sequence = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++sequence, callback);
    return sequence;
  });
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => frames.delete(frame));
  vi.stubGlobal('matchMedia', () => new EventTarget());

  const resize = { observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn() };
  const intersection = { observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn() };
  let onResize!: ResizeObserverCallback;
  let onIntersection!: IntersectionObserverCallback;
  vi.stubGlobal('ResizeObserver', function (callback: ResizeObserverCallback) {
    onResize = callback;
    return resize;
  });
  vi.stubGlobal('IntersectionObserver', function (callback: IntersectionObserverCallback) {
    onIntersection = callback;
    return intersection;
  });

  const send = vi.fn();
  const engine = { mode: () => 'worker' as const, switching: () => false, send };
  const [shown, show] = createSignal(true);
  let board!: ReturnType<typeof createFaceBoard>;
  const dispose = render(() => {
    const [faceMode] = createSignal<FaceMode>('gpu-canvas');
    const [canvas] = createSignal<HTMLCanvasElement>();
    board = createFaceBoard({
      developer: { faceMode, setFaceMode: vi.fn() },
      canvas,
      engine,
      setWorkerEnabled: vi.fn()
    });
    return (
      <FaceBoardContext value={board}>
        <Show when={shown()}><GpuFace recipe="studio.swatch" data="#d03060" /></Show>
      </FaceBoardContext>
    );
  }, host);

  try {
    flush();
    const anchor = host.querySelector<HTMLElement>('[data-gpu-face]')!;
    expect(anchor).toBeInstanceOf(HTMLElement);
    const measure = vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(new DOMRect(2, 4, 20, 10));
    anchor.checkVisibility = () => true;
    advance();
    expect(resize.observe).toHaveBeenCalledWith(anchor, undefined);
    expect(intersection.observe).toHaveBeenCalledWith(anchor);

    intersect(true);
    onResize([], resize as unknown as ResizeObserver);
    board.invalidate();
    board.invalidate();
    advance();
    expect(measure).toHaveBeenCalledOnce();
    expect(update.mock.lastCall?.[0].get(anchor)).toMatchObject({
      faces: [{ recipe: 'studio.swatch', props: '#d03060', x: 0, y: 0, width: 20, height: 10 }]
    });

    intersect(false);
    advance();
    expect(update.mock.lastCall?.[0].size).toBe(0);
    show(false);
    flush();
    advance();
    expect(resize.unobserve).toHaveBeenCalledWith(anchor);
    expect(intersection.unobserve).toHaveBeenCalledWith(anchor);
    expect(send).not.toHaveBeenCalled();

    function intersect(isIntersecting: boolean) {
      const rect = new DOMRect(2, 4, 20, 10);
      onIntersection([{
        target: anchor, isIntersecting, time: 0, rootBounds: null,
        boundingClientRect: rect, intersectionRect: rect, intersectionRatio: isIntersecting ? 1 : 0
      }], intersection as unknown as IntersectionObserver);
    }
  } finally {
    board.invalidate();
    dispose();
  }

  expect(frames.size).toBe(0);
  expect(resize.disconnect).toHaveBeenCalledOnce();
  expect(intersection.disconnect).toHaveBeenCalledOnce();

  function advance() {
    expect(frames.size).toBe(1);
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(0));
  }
});

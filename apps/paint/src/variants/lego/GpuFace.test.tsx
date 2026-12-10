// @vitest-environment jsdom
import { defaultCamera } from '@app-game/paint-core/camera';
import { render } from '@solidjs/web';
import { flush, Show, createSignal } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import type { FaceMode } from '../../features/developer';
import { createFaceBoard, FaceBoardContext, GpuFace } from './GpuFace';
import styles from './LegoStudio.module.css';

const update = vi.hoisted(() => vi.fn());
vi.mock('../../features/gpu-faces', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/gpu-faces')>()),
  createFaceHost: () => ({ update })
}));

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  update.mockClear();
});

it('coalesces anchor visibility, resize, and explicit invalidation, then detaches on unmount', () => {
  const host = document.createElement('div');
  document.body.append(host);
  const { advance, resize, intersection, onResize, intersect, frames } = stubLayoutObservers();
  const [shown, show] = createSignal(true);
  const { dispose, send, board, anchor } = mountFace(host, 'gpu-canvas', shown);
  try {
    const measure = vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(new DOMRect(2, 4, 20, 10));
    advance();
    expect(resize.observe).toHaveBeenCalledWith(anchor, undefined);
    expect(intersection.observe).toHaveBeenCalledWith(anchor);

    intersect(anchor, true);
    onResize();
    board.invalidate();
    board.invalidate();
    advance();
    expect(measure).toHaveBeenCalledOnce();
    expect(update.mock.lastCall?.[0].get(anchor)).toMatchObject({
      faces: [{ recipe: 'studio.swatch', props: '#d03060', x: 0, y: 0, width: 20, height: 10 }]
    });

    intersect(anchor, false);
    advance();
    expect(update.mock.lastCall?.[0].size).toBe(0);
    show(false);
    flush();
    advance();
    expect(resize.unobserve).toHaveBeenCalledWith(anchor);
    expect(intersection.unobserve).toHaveBeenCalledWith(anchor);
    expect(send).not.toHaveBeenCalled();
  } finally {
    board.invalidate();
    dispose();
  }

  expect(frames.size).toBe(0);
  expect(resize.disconnect).toHaveBeenCalledOnce();
  expect(intersection.disconnect).toHaveBeenCalledOnce();
});

it('omits overlay faces on overlap with chrome or a higher plate, including pointer-transparent chrome', () => {
  const host = document.createElement('div');
  host.className = styles.board!;
  vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 100));
  const plate = document.createElement('div');
  plate.className = styles.panel!;
  host.append(plate);
  document.body.append(host);
  const { advance, intersect } = stubLayoutObservers();
  const { dispose, board, anchor } = mountFace(plate, 'gpu-overlay');
  vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 80, 50));

  try {
    advance();
    intersect(anchor, true);
    advance();
    expect(update.mock.lastCall?.[0].get(host).faces).toHaveLength(1);

    const covers = [
      { className: styles.band!, zIndex: '2' },
      { className: styles.selection!, zIndex: '2' },
      { className: styles.editHint!, zIndex: 'auto' },
      { className: styles.selectionBar!, zIndex: '6' },
      { className: `${styles.panel} ${styles.owned}`, zIndex: '5' },
      { className: styles.panel!, zIndex: '3', attribute: 'data-moving' },
      { className: styles.panel!, zIndex: '2', attribute: 'data-floating' },
      { className: 'board-child', zIndex: '1' }
    ];
    for (const { className, zIndex, attribute } of covers) {
      const occluder = document.createElement('div');
      occluder.className = className;
      occluder.style.cssText = `position:absolute;pointer-events:none;z-index:${zIndex}`;
      if (attribute) {
        occluder.setAttribute(attribute, '');
      }

      // This overlap contains none of the old center and corner hit-test points.
      const measure = vi.spyOn(occluder, 'getBoundingClientRect').mockReturnValue(new DOMRect(86, 23, 20, 6));
      host.append(occluder);
      board.invalidate();
      board.invalidate();
      advance();
      expect(update.mock.lastCall?.[0].size, className).toBe(0);
      expect(measure).toHaveBeenCalledOnce();

      // Stack ties follow sibling order. Touching the edge leaves the face visible.
      occluder.style.zIndex = '0';
      host.prepend(occluder);
      board.invalidate();
      advance();
      expect(update.mock.lastCall?.[0].get(host).faces).toHaveLength(1);
      occluder.style.zIndex = '7';
      measure.mockReturnValue(new DOMRect(90, 23, 20, 6));
      board.invalidate();
      advance();
      expect(update.mock.lastCall?.[0].get(host).faces).toHaveLength(1);
      occluder.remove();
    }
  } finally {
    dispose();
  }
});

it('does no face work in DOM mode: no anchor, observer, frame or host update, however often it is invalidated', () => {
  const host = document.createElement('div');
  document.body.append(host);
  const { frames, resize, intersection } = stubLayoutObservers();
  const observers = vi.fn();
  vi.stubGlobal('ResizeObserver', observers);
  vi.stubGlobal('IntersectionObserver', observers);
  let board!: ReturnType<typeof createFaceBoard>;
  const dispose = render(() => {
    const [faceMode] = createSignal<FaceMode>('dom');
    const [canvas] = createSignal<HTMLCanvasElement>();
    board = createFaceBoard({
      host: {
        developer: { faceMode, setFaceMode: vi.fn() },
        canvas,
        size: () => ({ width: 200, height: 100 })
      },
      document: {
        engine: { mode: () => 'worker' as const, switching: () => false },
        setWorkerEnabled: vi.fn()
      },
      commands: {
        operators: { dispatch: vi.fn() }
      }
    });
    return (
      <FaceBoardContext value={board}>
        <GpuFace recipe="studio.swatch" data="#d03060" />
      </FaceBoardContext>
    );
  }, host);

  try {
    flush();
    for (let transition = 0; transition < 5; transition++) {
      board.invalidate();
    }

    flush();
    expect(board.enabled()).toBe(false);
    expect(host.querySelector('[data-gpu-face]')).toBeNull();
    expect(frames.size).toBe(0);
    expect(observers).not.toHaveBeenCalled();
    expect(resize.observe).not.toHaveBeenCalled();
    expect(intersection.observe).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

function stubLayoutObservers() {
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

  return {
    frames, resize, intersection, advance,
    onResize: () => onResize([], resize as unknown as ResizeObserver),
    intersect
  };

  function intersect(anchor: HTMLElement, isIntersecting: boolean) {
    const rect = new DOMRect(2, 4, 20, 10);
    onIntersection([{
      target: anchor, isIntersecting, time: 0, rootBounds: null,
      boundingClientRect: rect, intersectionRect: rect, intersectionRatio: 1
    }], intersection as unknown as IntersectionObserver);
  }

  function advance() {
    expect(frames.size).toBe(1);
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(0));
  }
}

function mountFace(host: HTMLElement, mode: FaceMode, shown = () => true) {
  const send = vi.fn();
  const engine = { mode: () => 'worker' as const, switching: () => false };
  let board!: ReturnType<typeof createFaceBoard>;
  const dispose = render(() => {
    const [faceMode] = createSignal<FaceMode>(mode);
    const [canvas] = createSignal<HTMLCanvasElement>();
    board = createFaceBoard({
      host: {
        developer: { faceMode, setFaceMode: vi.fn() },
        canvas,
        size: () => ({ width: 200, height: 100 })
      },
      document: {
        engine,
        setWorkerEnabled: vi.fn()
      },
      commands: {
        operators: { dispatch: send }
      }
    });
    return (
      <FaceBoardContext value={board}>
        <Show when={shown()}><GpuFace recipe="studio.swatch" data="#d03060" /></Show>
      </FaceBoardContext>
    );
  }, host);

  flush();
  const anchor = host.querySelector<HTMLElement>('[data-gpu-face]')!;
  expect(anchor).toBeInstanceOf(HTMLElement);
  anchor.checkVisibility = () => true;
  return { dispose, send, board, anchor };
}

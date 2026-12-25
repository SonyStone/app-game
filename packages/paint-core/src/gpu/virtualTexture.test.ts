import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaultCamera } from '../camera';
import { createDocument } from '../document';
import { createVirtualPages, PAGE_SIDE, type VirtualPage } from '../virtualPages';
import { atlasPages, createVirtualTexture, fairShare } from './virtualTexture';

vi.mock('../virtualPages', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../virtualPages')>()),
  createVirtualPages: vi.fn()
}));

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => vi.useRealTimers());

it('writes newly prepared pages immediately when no frame is encoding', async () => {
  const { virtual, request, write } = fixture(1);
  request();

  await vi.advanceTimersByTimeAsync(1);
  expect(write).toHaveBeenCalledOnce();
  virtual.destroy();
});

it('drains ready uploads when the last encoding frame closes', async () => {
  const { virtual, request, write } = fixture(2);
  const endFirst = virtual.beginFrame();
  const endSecond = virtual.beginFrame();
  request();
  await vi.advanceTimersByTimeAsync(2);

  expect(virtual.hasRefinements()).toBe(true);
  expect(virtual.uploadRefinements(Infinity)).toBe(0);
  endFirst();
  expect(write).not.toHaveBeenCalled();

  endSecond();
  expect(write).toHaveBeenCalledTimes(2);
  virtual.destroy();
});

it('uses the idle timer for deferred uploads and waits for submission if a new frame starts', async () => {
  const { virtual, request, write } = fixture(3);
  const endFirst = virtual.beginFrame();
  request();
  await vi.advanceTimersByTimeAsync(2);
  endFirst(1);
  expect(write).toHaveBeenCalledTimes(1);

  const endSecond = virtual.beginFrame();
  await vi.advanceTimersByTimeAsync(16);
  expect(write).toHaveBeenCalledTimes(1);
  endSecond(1);
  expect(write).toHaveBeenCalledTimes(2);

  await vi.advanceTimersByTimeAsync(16);
  expect(write).toHaveBeenCalledTimes(3);
  expect(virtual.hasRefinements()).toBe(false);
  virtual.destroy();
});

it('rejects queued refinements on destroy and wakes callers waiting for idle', async () => {
  const { virtual, request, write, changed, failure } = fixture(2);
  const end = virtual.beginFrame();
  request();
  await vi.advanceTimersByTimeAsync(2);
  end(0);
  expect(virtual.hasRefinements()).toBe(true);
  const idle = virtual.whenIdle();

  virtual.destroy();
  await idle;
  await vi.advanceTimersByTimeAsync(16);
  expect(virtual.stats().pending).toBe(0);
  expect(virtual.hasRefinements()).toBe(false);
  expect(write).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
  expect(failure).not.toHaveBeenCalled();
});

it('bounds pending refinement pixels and leaves page work slots available for blocking prepare', async () => {
  const { virtual, request, write, bordered, document, coverage } = fixture(8);
  const end = virtual.beginFrame();
  request();
  await vi.advanceTimersByTimeAsync(8);

  expect(virtual.hasRefinements()).toBe(true);
  expect(bordered).toHaveBeenCalledTimes(4);
  expect(virtual.stats().activePageJobs).toBe(0);
  expect(write).not.toHaveBeenCalled();

  const prepare = vi.fn();
  const prepared = virtual.prepare([...document.layers]).then(prepare);
  await vi.advanceTimersByTimeAsync(16);
  expect(prepare).toHaveBeenCalledOnce();
  await prepared;
  expect(bordered).toHaveBeenLastCalledWith(coverage, expect.any(Function));
  expect(write).toHaveBeenCalledOnce();
  expect(virtual.hasRefinements()).toBe(true);

  end();
  virtual.destroy();
});

it('does not spend a slow frame on a queued page that prepare already made resident', async () => {
  const { virtual, request, write, document } = fixture(1, true);
  const end = virtual.beginFrame();
  request();
  await vi.advanceTimersByTimeAsync(2);
  expect(write).not.toHaveBeenCalled();

  await virtual.prepare([...document.layers]);
  expect(write).toHaveBeenCalledOnce();

  end(1);
  expect(write).toHaveBeenCalledTimes(2);
  expect(virtual.hasRefinements()).toBe(false);
  virtual.destroy();
});

it('adds banks while the view needs more pages than the atlas has, and drops them with the drawing', () => {
  const { virtual, request, banks } = fixture(500, false, 768);
  expect(banks()).toBe(1);

  // 500 pages and room around them take three banks of 256.
  request();
  expect(banks()).toBe(3);

  request([]);
  expect(banks()).toBe(1);
  virtual.destroy();
  expect(banks()).toBe(0);
});

it('keeps the atlas within its limit', () => {
  const { virtual, request, banks } = fixture(500, false, 512);
  request();
  expect(banks()).toBe(2);
  virtual.destroy();
});

it('meets small needs in full and shares the rest among the large ones', () => {
  expect(fairShare([10, 20, 30], 60)).toBe(128);
  expect(fairShare([2, 100, 3, 100], 105)).toBe(50);
  expect(fairShare([100, 100], 6)).toBe(4);
  expect(fairShare([], 256)).toBe(128);
});

it('sizes the atlas by the memory of the device', () => {
  expect([undefined, 0.5, 4, 8, 32].map(atlasPages)).toEqual([256, 256, 512, 1024, 2048]);
});

/**
 * Exercises real demand, scheduling and upload logic without allocating a GPU atlas or generating pixels.
 * `visibleCoverage` also requests the coverage page as visible detail, so `prepare` can write a queued refinement.
 */
function fixture(detailCount: number, visibleCoverage = false, maxPages = 256) {
  const document = createDocument();
  const coverage: VirtualPage = { layerId: document.activeId, x: 0, y: 0, level: 1 };
  const detail = Array.from({ length: detailCount }, (_, x) => ({ ...coverage, x, level: 0 }));
  const pixels = new Uint8Array(PAGE_SIDE * PAGE_SIDE * 4);
  const bordered = vi.fn(async (_page: VirtualPage) => pixels);
  const pages = {
    bordered,
    clear: vi.fn(),
    isCovered: () => false,
    overview: vi.fn<() => VirtualPage[]>(() => []),
    retain: vi.fn(async () => {}),
    stats: () => ({}),
    sync: vi.fn(),
    token: () => 'current',
    visible: () => (visibleCoverage ? [coverage, ...detail] : detail)
  };
  vi.mocked(createVirtualPages).mockReturnValue(pages as unknown as ReturnType<typeof createVirtualPages>);

  const write = vi.fn();
  let banks = 0;
  const texture = { createView: () => ({}), destroy: () => void banks-- };
  const gpu = {
    device: { limits: { maxTextureArrayLayers: 256 }, queue: { writeTexture: write } },
    createTexture: () => ({ $usage: () => (banks++, texture) }),
    createBuffer: () => ({ $usage: () => ({ destroy: vi.fn() }) }),
    createBindGroup: () => ({}),
    createSampler: () => ({}),
    createRenderPipeline: () => ({}),
    unwrap: (resource: unknown) => resource
  } as unknown as Parameters<typeof createVirtualTexture>[0];
  const changed = vi.fn();
  const failure = vi.fn();
  const virtual = createVirtualTexture(gpu, async () => pixels, changed, failure, undefined, undefined, maxPages);
  const view = virtual.view();

  return {
    virtual,
    write,
    changed,
    failure,
    bordered,
    document,
    coverage,
    /** Textures of the atlas that are alive. */
    banks: () => banks,
    /** Draws a frame of `layers`, which asks for the pages of the active one when it is among them. */
    request(layers = document.layers) {
      view.begin(layers, defaultCamera(), { width: 16, height: 16 }, 1);
      if (layers.includes(document.active)) {
        view.plan(document.active, defaultCamera(), { width: 16, height: 16 }, 1, () => {});
      }

      view.end();
      // A different layer snapshot passed to prepare adds coverage that was absent for these refinement requests.
      pages.overview.mockReturnValue([coverage]);
    }
  };
}

// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createViewSize, isViewMeasured, unmeasuredViewSize } from './createViewSize';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('reports the unmeasured size until the stage has a layout box, then its client size, and again once it is removed', () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(0);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(1000);
  const [stage, setStage] = createSignal<HTMLElement>();
  const { size, dispose } = createRoot((dispose) => ({ size: createViewSize(stage), dispose }));
  try {
    flush();
    expect(size()).toBe(unmeasuredViewSize);
    expect(isViewMeasured(size())).toBe(false);

    // A stage attached before layout reads zero wide: still unmeasured, so no layout is drawn for a 0×0 view.
    const element = document.createElement('div');
    setStage(element);
    flush();
    expect(size()).toBe(unmeasuredViewSize);

    width.mockReturnValue(1440);
    setStage(undefined);
    flush();
    setStage(element);
    flush();
    expect(size()).toEqual({ width: 1440, height: 1000 });
    expect(isViewMeasured(size())).toBe(true);

    setStage(undefined);
    flush();
    expect(size()).toBe(unmeasuredViewSize);
  } finally {
    dispose();
  }
});

it('tells a measured one-pixel stage from the unmeasured size', () => {
  expect(isViewMeasured({ width: 1, height: 1 })).toBe(true);
  expect(isViewMeasured(unmeasuredViewSize)).toBe(false);
});

it('switches between the unmeasured size and a real one-pixel box in both directions', () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(0);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(1);
  const [stage, setStage] = createSignal<HTMLElement | undefined>(document.createElement('div'));
  const { size, dispose } = createRoot((dispose) => ({ size: createViewSize(stage), dispose }));
  try {
    flush();
    expect(isViewMeasured(size())).toBe(false);

    width.mockReturnValue(1);
    setStage(document.createElement('div'));
    flush();
    expect(size()).toEqual({ width: 1, height: 1 });
    expect(isViewMeasured(size())).toBe(true);

    setStage(undefined);
    flush();
    expect(size()).toBe(unmeasuredViewSize);
  } finally {
    dispose();
  }
});

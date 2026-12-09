// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { notifyPaintCanvas } from '../../shared/paintCanvasUpdates';
import { observeMainCanvas, overviewInterval } from './observeOverviewCanvas';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('captures synchronously at face resolution and checks for stale pixels across remounts', () => {
  vi.useFakeTimers();
  const { source, context } = setup();
  const receive = vi.fn();
  const requestFrame = vi.fn(() => true);
  const size = () => ({ width: 1120, height: 1000 });
  const first = observeMainCanvas(source, receive, size, requestFrame);
  expect(requestFrame).toHaveBeenCalledOnce();
  expect(context.drawImage).not.toHaveBeenCalled();

  notifyPaintCanvas(source);
  const [sample] = receive.mock.lastCall!;
  expect(sample).toMatchObject({ width: 1120, height: 800 });
  expect(context.globalCompositeOperation).toBe('copy');
  expect(context.drawImage).toHaveBeenCalledWith(source, 0, 0, 1120, 800);
  expect(context.drawImage.mock.invocationCallOrder[0]).toBeLessThan(receive.mock.invocationCallOrder[0]!);
  first.stop();

  const remount = observeMainCanvas(source, receive, size, requestFrame);
  expect(receive.mock.lastCall?.[0]).toBe(sample);
  expect(context.drawImage).toHaveBeenCalledOnce();
  expect(requestFrame).toHaveBeenCalledOnce();
  remount.stop();

  vi.advanceTimersByTime(Math.ceil(overviewInterval));
  notifyPaintCanvas(source);
  const resume = observeMainCanvas(source, receive, size, requestFrame);
  expect(receive.mock.lastCall?.[0]).toBe(sample);
  expect(context.drawImage).toHaveBeenCalledOnce();
  expect(requestFrame).toHaveBeenCalledTimes(2);
  notifyPaintCanvas(source);
  expect(context.drawImage).toHaveBeenCalledTimes(2);
  resume.stop();
});

it('samples during a burst and requests one trailing present if the last frame was skipped', () => {
  vi.useFakeTimers();
  const { source, context } = setup();
  const receive = vi.fn();
  const requestFrame = vi.fn(() => present(source));
  const observation = observeMainCanvas(source, receive, () => ({ width: 500, height: 400 }), requestFrame);

  for (let index = 0; index < 16; index++) {
    vi.advanceTimersByTime(16);
    notifyPaintCanvas(source);
  }

  expect(context.drawImage).toHaveBeenCalledTimes(4);
  expect(receive).toHaveBeenCalledTimes(4);
  expect(requestFrame).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(Math.floor(overviewInterval));
  expect(requestFrame).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1);
  expect(requestFrame).toHaveBeenCalledTimes(2);
  expect(context.drawImage).toHaveBeenCalledTimes(5);
  expect(receive).toHaveBeenCalledTimes(5);
  expect(vi.getTimerCount()).toBe(0);

  notifyPaintCanvas(source);
  expect(vi.getTimerCount()).toBe(1);
  observation.stop();
  vi.runAllTimers();
  expect(requestFrame).toHaveBeenCalledTimes(2);
  expect(context.drawImage).toHaveBeenCalledTimes(5);
});

it('coalesces idle resizes and captures at the latest live size', () => {
  vi.useFakeTimers();
  const { source, context } = setup();
  const size = { width: 600, height: 400 };
  const requestFrame = vi.fn(() => present(source));
  const observation = observeMainCanvas(source, vi.fn(), () => size, requestFrame);
  expect(context.drawImage).toHaveBeenLastCalledWith(source, 0, 0, 600, 400);

  size.width = 800;
  observation.resize?.();
  size.width = 900;
  size.height = 850;
  observation.resize?.();
  expect(requestFrame).toHaveBeenCalledOnce();
  vi.runAllTimers();
  expect(requestFrame).toHaveBeenCalledTimes(2);
  expect(context.drawImage).toHaveBeenLastCalledWith(source, 0, 0, 900, 800);
  observation.stop();
});

it('warns once for repeated sampling failures on a canvas, including after reattaching', () => {
  vi.useFakeTimers();
  const { source, context } = setup();
  const size = () => ({ width: 500, height: 400 });
  const error = new Error('copy failed');
  context.drawImage.mockImplementation(() => { throw error; });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const receive = vi.fn();
  const requestFrame = () => present(source);
  observeMainCanvas(source, receive, size, requestFrame).stop();
  vi.advanceTimersByTime(Math.ceil(overviewInterval));
  const observation = observeMainCanvas(source, receive, size, requestFrame);
  expect(context.drawImage).toHaveBeenCalledTimes(2);
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), error);
  expect(receive).not.toHaveBeenCalled();
  observation.stop();
});

it('asks again after the engine drops a frame request, and retries a failed capture only once', () => {
  vi.useFakeTimers();
  const { source, context } = setup();
  let switching = true;
  const requestFrame = vi.fn(() => (switching ? false : present(source)));
  const receive = vi.fn();
  const observation = observeMainCanvas(source, receive, () => ({ width: 500, height: 400 }), requestFrame);
  expect(requestFrame).toHaveBeenCalledOnce();
  expect(context.drawImage).not.toHaveBeenCalled();

  vi.advanceTimersByTime(Math.ceil(overviewInterval));
  expect(requestFrame).toHaveBeenCalledTimes(2);
  switching = false;
  vi.advanceTimersByTime(Math.ceil(overviewInterval));
  expect(requestFrame).toHaveBeenCalledTimes(3);
  expect(receive).toHaveBeenCalledOnce();

  vi.spyOn(console, 'warn').mockImplementation(() => {});
  context.drawImage.mockImplementation(() => {
    throw new Error('copy failed');
  });
  vi.advanceTimersByTime(Math.ceil(overviewInterval));
  notifyPaintCanvas(source);
  vi.runAllTimers();
  expect(requestFrame).toHaveBeenCalledTimes(4);
  expect(vi.getTimerCount()).toBe(0);
  observation.stop();
});

it('never polls the engine while captures keep failing between natural presents', () => {
  vi.useFakeTimers();
  const { source, context } = setup();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  context.drawImage.mockImplementation(() => {
    throw new Error('copy failed');
  });
  const requestFrame = vi.fn(() => present(source));
  const receive = vi.fn();
  const observation = observeMainCanvas(source, receive, () => ({ width: 500, height: 400 }), requestFrame);
  for (let index = 0; index < 10; index++) {
    vi.advanceTimersByTime(100);
    notifyPaintCanvas(source);
  }

  vi.runAllTimers();
  expect(requestFrame.mock.calls.length).toBeLessThanOrEqual(2);
  expect(receive).not.toHaveBeenCalled();

  context.drawImage.mockImplementation(() => {});
  vi.advanceTimersByTime(100);
  notifyPaintCanvas(source);
  expect(receive).toHaveBeenCalledOnce();

  // The recovery ended the streak, so the next failure earns one fresh retry.
  const requests = requestFrame.mock.calls.length;
  context.drawImage.mockImplementation(() => {
    throw new Error('copy failed');
  });
  vi.advanceTimersByTime(100);
  notifyPaintCanvas(source);
  vi.runAllTimers();
  expect(requestFrame).toHaveBeenCalledTimes(requests + 1);
  observation.stop();
});

/** Stands in for the engine: presents the canvas and accepts the request. */
function present(source: HTMLCanvasElement) {
  notifyPaintCanvas(source);
  return true;
}

function setup() {
  const source = document.createElement('canvas');
  source.width = 1600;
  source.height = 800;
  const context = { drawImage: vi.fn(), globalCompositeOperation: 'source-over' };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as GPUCanvasContext);
  return { source, context };
}

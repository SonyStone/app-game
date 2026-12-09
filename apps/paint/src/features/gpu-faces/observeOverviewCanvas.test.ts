// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { notifyPaintCanvas } from '../engine/paintCanvasUpdates';
import { observeMainCanvas } from './observeOverviewCanvas';

afterEach(() => vi.restoreAllMocks());

it('captures synchronously at bounded size and replays the cached sample across remounts', () => {
  const source = document.createElement('canvas');
  source.width = 1600;
  source.height = 800;
  const context = { drawImage: vi.fn(), globalCompositeOperation: 'source-over' };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as GPUCanvasContext);
  const receive = vi.fn();
  const requestFrame = vi.fn();
  const stop = observeMainCanvas(source, receive, requestFrame);
  expect(requestFrame).toHaveBeenCalledOnce();
  expect(context.drawImage).not.toHaveBeenCalled();

  notifyPaintCanvas(source);
  const [sample] = receive.mock.lastCall!;
  expect(sample).toMatchObject({ width: 320, height: 160 });
  expect(context.globalCompositeOperation).toBe('copy');
  expect(context.drawImage).toHaveBeenCalledWith(source, 0, 0, 320, 160);
  expect(context.drawImage.mock.invocationCallOrder[0]).toBeLessThan(receive.mock.invocationCallOrder[0]!);
  stop();

  const remount = observeMainCanvas(source, receive, requestFrame);
  expect(receive.mock.lastCall?.[0]).toBe(sample);
  expect(context.drawImage).toHaveBeenCalledOnce();
  expect(requestFrame).toHaveBeenCalledOnce();
  remount();

  notifyPaintCanvas(source);
  const resume = observeMainCanvas(source, receive, requestFrame);
  expect(receive.mock.lastCall?.[0]).toBe(sample);
  expect(context.drawImage).toHaveBeenCalledOnce();
  expect(requestFrame).toHaveBeenCalledTimes(2);
  notifyPaintCanvas(source);
  expect(context.drawImage).toHaveBeenCalledTimes(2);
  resume();
});

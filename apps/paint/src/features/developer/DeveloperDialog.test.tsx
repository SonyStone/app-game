// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { DeveloperDialog } from './DeveloperDialog';

let dispose: (() => void) | undefined;
const original = new Map(
  ['showModal', 'close'].map((key) => [key, Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, key)])
);
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const [key, descriptor] of original) {
    if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, key, descriptor);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, key);
  }
});

it.each([true, false])('shows raw support (%s), switches controls and handles Escape', (supported) => {
  vi.stubGlobal('isSecureContext', supported);
  vi.stubGlobal('onpointerrawupdate', null);
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      }
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      }
    }
  });
  const [pointerDebug, setPointerDebug] = createSignal(false);
  const [debug, setDebug] = createSignal(false);
  const [adaptiveQuality, setAdaptiveQuality] = createSignal(false);
  const [liveTail, setLiveTail] = createSignal(true);
  const [showPenCursor, setShowPenCursor] = createSignal(false);
  const [predictStrokes, setPredictStrokes] = createSignal(false);
  const [inkTrail, setInkTrail] = createSignal(false);
  const [warmGpu, setWarmGpu] = createSignal(true);
  const [rawReceived, setRawReceived] = createSignal(false);
  const [performanceMonitor, setPerformanceMonitor] = createSignal(false);
  const close = vi.fn();
  const onWorkerEnabledChange = vi.fn();
  const settings = {
    pointerDebug,
    setPointerDebug,
    debug,
    setDebug,
    adaptiveQuality,
    setAdaptiveQuality,
    liveTail,
    setLiveTail,
    showPenCursor,
    setShowPenCursor,
    predictStrokes,
    setPredictStrokes,
    inkTrail,
    setInkTrail,
    warmGpu,
    setWarmGpu,
    performanceMonitor,
    setPerformanceMonitor,
    rawReceived,
    faceMode: createSignal<'dom'>('dom')[0],
    setFaceMode: vi.fn(),
    markRawReceived: () => setRawReceived(true)
  };
  dispose = render(
    () => (
      <DeveloperDialog
        settings={settings}
        ready
        workerEnabled
        switching={false}
        metrics={{ gpu: 1048576, ms: 1.2 }}
        onWorkerEnabledChange={onWorkerEnabledChange}
        close={close}
      />
    ),
    document.body
  );
  flush();
  const dialog = document.querySelector('dialog')!;
  expect(dialog.open).toBe(true);
  expect(dialog.textContent).toContain(supported ? 'Available · waiting for pen' : 'Unavailable · using pointermove');
  setRawReceived(true);
  flush();
  expect(dialog.textContent).toContain(supported ? 'Receiving pen events' : 'Unavailable · using pointermove');
  const inputs = [...dialog.querySelectorAll('input')];
  const [predict, ink, warm, tail, cursor, quality, worker, pointer, wireframe, monitor] = inputs;
  // Every switch is described by its own line.
  for (const input of inputs) {
    const note = document.getElementById(input.getAttribute('aria-describedby')!);
    expect(note?.textContent?.length).toBeGreaterThan(20);
  }
  expect(predict!.closest('fieldset')!.textContent).toContain('remembered on this device');
  pointer!.click();
  wireframe!.click();
  tail!.click();
  predict!.click();
  ink!.click();
  warm!.click();
  cursor!.click();
  worker!.click();
  quality!.click();
  monitor!.click();
  flush();
  expect([predictStrokes(), inkTrail(), warmGpu()]).toEqual([true, true, false]);
  expect(adaptiveQuality()).toBe(true);
  expect(onWorkerEnabledChange).toHaveBeenCalledWith(false);
  expect(worker!.checked).toBe(true);
  expect(dialog.textContent).toContain('switching resets undo');
  flush();
  expect(pointerDebug()).toBe(true);
  expect(debug()).toBe(true);
  expect(liveTail()).toBe(false);
  expect(showPenCursor()).toBe(true);
  expect(performanceMonitor()).toBe(true);
  dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  expect(close).toHaveBeenCalledOnce();
});

// @vitest-environment jsdom
import { createRoot, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { createPaintSession } from './createPaintSession';

const { cameraRead } = vi.hoisted(() => ({ cameraRead: vi.fn() }));
vi.mock('../camera', async (load) => {
  const camera = await load<typeof import('../camera')>();
  return {
    ...camera,
    createPaintCamera(...args: Parameters<typeof camera.createPaintCamera>) {
      const controller = camera.createPaintCamera(...args);
      return { ...controller, current: () => { cameraRead(); return controller.current(); } };
    }
  };
});

it('updates pen hover before recording and records rejected palms before touch-camera capture', async () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  const { session, dispose } = createRoot((dispose) => ({ session: createPaintSession(), dispose }));
  try {
    session.host.setEditor(document.body);
    await session.tools.loaded;
    flush();
    session.host.recorder.start();
    flush();

    // The recorder reads pressure as it samples a pointerdown. Observe the hover state at that exact point.
    const readPressure = vi.fn(() => session.host.penHover.hovers());
    function press(pointerType: string, pointerId: number, clientX: number) {
      const event = Object.assign(new MouseEvent('pointerdown', { clientX, bubbles: true, cancelable: true }), {
        pointerId,
        pointerType
      });
      Object.defineProperty(event, 'pressure', {
        get() {
          readPressure();
          return 0.5;
        }
      });
      document.body.dispatchEvent(event);
      return event;
    }

    expect(session.host.penHover.hovers()).toBeUndefined();
    press('pen', 1, 500);
    expect(readPressure).toHaveLastReturnedWith(false);
    flush();

    cameraRead.mockClear();
    readPressure.mockClear();
    expect(press('touch', 2, 200).defaultPrevented).toBe(true);
    expect(readPressure).toHaveBeenCalledOnce();
    expect(cameraRead).not.toHaveBeenCalled();

    expect(press('touch', 3, 800).defaultPrevented).toBe(false);
    expect(cameraRead).toHaveBeenCalledOnce();
  } finally {
    dispose();
    vi.unstubAllGlobals();
  }
});

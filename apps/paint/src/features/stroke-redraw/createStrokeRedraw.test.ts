// @vitest-environment jsdom
import { defaultBrush, type Brush } from '@app-game/paint-core/brush';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createStrokeRedraw } from './createStrokeRedraw';

const disposers: (() => void)[] = [];
afterEach(() => disposers.splice(0).forEach((dispose) => dispose()));

it('draws the latest stroke again on every edit of its brush, in the colors it had', async () => {
  const { stroke, brush, edit, redraw, replies } = setup();
  edit({ size: 10 });
  expect(redraw).not.toHaveBeenCalled();
  stroke.begun(brush());
  flush();
  expect(stroke.follows()).toBe(true);
  edit({ color: '#ff0000' });
  expect(redraw).not.toHaveBeenCalled();
  edit({ size: 40 });
  expect(redraw).toHaveBeenCalledExactlyOnceWith({ ...defaultBrush(), size: 40 });
  replies.shift()!('committed');
  await settle();

  // Cancel puts the settings back as well, which is no edit to follow.
  stroke.restore();
  edit({ size: 10 });
  replies.shift()!('committed');
  await settle();
  expect(redraw).toHaveBeenCalledTimes(2);
  expect(redraw).toHaveBeenLastCalledWith(undefined);
});

it('leaves a stroke of another brush alone, also after its preset is chosen again', () => {
  const { stroke, brush, edit, choose, redraw } = setup();
  stroke.begun(brush());
  flush();
  choose('pencil', { size: 3 });
  edit({ size: 5 });
  stroke.restore();
  expect(stroke.follows()).toBe(false);
  choose('ink', { size: 20 });
  expect(redraw).not.toHaveBeenCalled();
  edit({ size: 21 });
  expect(redraw).toHaveBeenCalledOnce();

  // The pen's eraser end draws with a brush of its own.
  stroke.begun(defaultBrush());
  flush();
  expect(stroke.follows()).toBe(false);
});

it('skips the settings a busy engine has no time for, ends at the last, and stops once refused', async () => {
  const { stroke, brush, edit, redraw, replies } = setup();
  stroke.begun(brush());
  flush();
  for (const size of [30, 31, 32, 33]) {
    edit({ size });
  }

  expect(redraw).toHaveBeenCalledOnce();
  replies.shift()!('committed');
  await settle();
  expect(redraw.mock.calls.map(([sent]) => sent?.size)).toEqual([30, 33]);
  replies.shift()!('refused');
  await settle();
  expect(stroke.follows()).toBe(false);
  edit({ size: 50 });
  expect(redraw).toHaveBeenCalledTimes(2);
});

function setup() {
  return createRoot((dispose) => {
    disposers.push(dispose);
    const [brush, setBrush] = createSignal<Brush>(defaultBrush());
    const [preset, setPreset] = createSignal('ink');
    const replies: ((status: 'committed' | 'refused') => void)[] = [];
    const redraw = vi.fn(
      (_brush?: Brush) =>
        new Promise<{ status: 'committed' | 'refused' }>((resolve) => replies.push((status) => resolve({ status })))
    );
    const stroke = createStrokeRedraw({ brush, preset, redraw });
    stroke.follow();
    flush();
    return {
      stroke, brush, redraw, replies,
      edit(patch: Partial<Brush>) {
        setBrush((now) => ({ ...now, ...patch }));
        flush();
      },
      choose(id: string, patch: Partial<Brush>) {
        setPreset(id);
        setBrush((now) => ({ ...now, ...patch }));
        flush();
      }
    };
  });
}

async function settle() {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve));
  flush();
}

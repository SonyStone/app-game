import { createRoot, flush } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import { createMorph, morphFrames } from './createMorph';

describe('morphFrames', () => {
  it('maps a panel to the source rectangle without stretching its contents', () => {
    const tile = { left: 140, top: 160, width: 100, height: 80 };
    const panel = { left: 100, top: 100, width: 400, height: 500 };
    const frames = morphFrames(tile, panel)!;
    expect(frames[0]).toEqual({
      transform: 'translate(40px, 60px) scale(0.25)',
      clipPath: 'inset(0px 0px 180px 0px round 8px)'
    });
    // The clipped height, after uniform scaling, is exactly the source height.
    expect((panel.height - 180) * (tile.width / panel.width)).toBe(tile.height);
    expect(frames[1]).toEqual({
      transform: 'translate(0px, 0px) scale(1)',
      clipPath: 'inset(0px 0px 0px 0px round 8px)'
    });
  });

  it('skips unmeasurable boxes instead of generating invalid transforms', () => {
    const rect = { left: 0, top: 0, width: 100, height: 100 };
    expect(morphFrames({ ...rect, width: 0 }, rect)).toBeUndefined();
    expect(morphFrames(rect, { ...rect, height: 0 })).toBeUndefined();
  });
});

it('disposes an in-flight morph without late writes or focus changes', async () => {
  const tile = document.createElement('button');
  const panel = document.createElement('section');
  const background = document.createElement('div');
  const content = document.createElement('div');
  const close = document.createElement('button');
  const rect = { left: 0, top: 0, width: 100, height: 100 };
  tile.getBoundingClientRect = () => rect as DOMRect;
  panel.getBoundingClientRect = () => ({ ...rect, width: 200, height: 300 }) as DOMRect;
  let resolve!: () => void;
  const finished = new Promise<void>((done) => {
    resolve = done;
  });
  const cancellations = [vi.fn(), vi.fn(), vi.fn()];
  for (const [index, element] of [panel, background, content].entries()) {
    element.animate = vi.fn(() => ({ finished, cancel: cancellations[index] }) as unknown as Animation);
  }

  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const focus = vi.spyOn(close, 'focus');
  const { morph, dispose } = createRoot((dispose) => ({
    morph: createMorph({
      panel: () => panel,
      background: () => background,
      content: () => content,
      focusTarget: () => close
    }),
    dispose
  }));
  try {
    morph.expand(tile);
    flush();
    expect(morph.open()).toBe(true);
    morph.close();
    expect(panel.animate).toHaveBeenCalledTimes(1);
    dispose();
    resolve();
    await Promise.resolve();
    await Promise.resolve();
    flush();
    expect(cancellations.every((cancel) => cancel.mock.calls.length === 1)).toBe(true);
    expect(focus).not.toHaveBeenCalled();
  } finally {
    dispose();
    vi.unstubAllGlobals();
  }
});

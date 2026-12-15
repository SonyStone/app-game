import { createRoot } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import { createLoupe, placeLoupe } from './createLoupe';

describe('loupe placement', () => {
  const bounds = { width: 500, height: 400 };
  it.each(['mouse', 'pen'])('centers a %s ring on the point', (kind) => {
    expect(placeLoupe({ x: 250, y: 200 }, kind, bounds)).toEqual({ x: 250, y: 200, side: 'center' });
  });
  it('places a finger ring above, including the exact threshold', () => {
    expect(placeLoupe({ x: 250, y: 160 }, 'touch', bounds)).toEqual({ x: 250, y: 60, side: 'above' });
  });
  it('flips left near the top when the full ring and gap fit', () => {
    expect(placeLoupe({ x: 160, y: 100 }, 'touch', bounds)).toEqual({ x: 60, y: 100, side: 'left' });
  });
  it('flips right when there is no room left', () => {
    expect(placeLoupe({ x: 80, y: 100 }, 'touch', bounds)).toEqual({ x: 180, y: 100, side: 'right' });
  });
  it('clamps edges and centers dimensions smaller than the ring', () => {
    expect(placeLoupe({ x: 0, y: 400 }, 'pen', bounds)).toEqual({ x: 60, y: 340, side: 'center' });
    expect(placeLoupe({ x: 0, y: 0 }, 'touch', { width: 90, height: 80 })).toEqual({ x: 45, y: 40, side: 'right' });
  });
});

describe('sampling lifetime', () => {
  function setup(pick = vi.fn(async () => '#123456' as string | null)) {
    let dispose!: () => void;
    const apply = vi.fn();
    const preview = vi.fn(async () => '#654321');
    const loupe = createRoot((end) => {
      dispose = end;
      return createLoupe({ pick, preview, apply });
    });
    return { loupe, dispose, apply, pick, preview };
  }
  const point = { x: 100, y: 100 };
  it('hover previews but never requests a full-detail pick', async () => {
    const { loupe, dispose, preview, pick, apply } = setup();
    loupe.hover(point);
    await Promise.resolve();
    expect(preview).toHaveBeenCalledWith(point);
    expect(pick).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    dispose();
  });
  it('ignores other pointers and samples the release point exactly once', async () => {
    const { loupe, dispose, pick, apply } = setup();
    loupe.begin(point, 'pen', 1);
    expect(loupe.begin(point, 'touch', 2)).toBe(false);
    await loupe.release(point, 2);
    expect(pick).not.toHaveBeenCalled();
    const end = { x: 120, y: 130 };
    await loupe.release(end, 1);
    expect(pick).toHaveBeenCalledExactlyOnceWith(end);
    expect(apply).toHaveBeenCalledWith('#123456');
    dispose();
  });
  it('a cancelled contact picks nothing', async () => {
    const { loupe, dispose, pick } = setup();
    loupe.begin(point, 'touch', 1);
    loupe.cancel(1);
    await loupe.release(point, 1);
    expect(pick).not.toHaveBeenCalled();
    dispose();
  });
  it('transparent pixels do not replace the current colour', async () => {
    const { loupe, dispose, apply } = setup(vi.fn(async () => null));
    loupe.begin(point, 'mouse', 1);
    await loupe.release(point, 1);
    expect(apply).not.toHaveBeenCalled();
    dispose();
  });
  it('drops exact results after disposal', async () => {
    let resolve!: (value: string) => void;
    const { loupe, dispose, apply } = setup(
      vi.fn(
        () =>
          new Promise<string>((done) => {
            resolve = done;
          })
      )
    );
    loupe.begin(point, 'pen', 1);
    const pending = loupe.release(point, 1);
    dispose();
    resolve('#abcdef');
    await pending;
    expect(apply).not.toHaveBeenCalled();
  });
  it('coalesces slow previews to the latest point and drops stale colours', async () => {
    const resolvers: ((value: string) => void)[] = [];
    let dispose!: () => void;
    const preview = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolvers.push(resolve);
        })
    );
    const loupe = createRoot((end) => {
      dispose = end;
      return createLoupe({ preview, pick: async () => null, apply: vi.fn() });
    });
    loupe.begin(point, 'pen', 1);
    const next = { x: 150, y: 100 };
    loupe.move(next, 1);
    resolvers[0]!('#111111');
    await Promise.resolve();
    expect(loupe.view()?.colour).toBeUndefined();
    expect(preview).toHaveBeenLastCalledWith(next);
    dispose();
    resolvers[1]!('#222222');
    await Promise.resolve();
  });
});

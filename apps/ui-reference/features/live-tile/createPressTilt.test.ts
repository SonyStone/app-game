import { createRoot, flush } from 'solid-js';
import { describe, expect, it } from 'vitest';
import { createPressTilt } from './createPressTilt';

describe('createPressTilt', () => {
  it('maps fractions to source rotations and sinks a centre press', () => {
    const { tilt, dispose } = createRoot((dispose) => ({ tilt: createPressTilt(), dispose }));
    tilt.press(0, 0, 1);
    flush();
    expect(tilt.rotationX()).toBe(7);
    expect(tilt.rotationY()).toBe(-7);
    expect(tilt.scale()).toBe(0.96);
    tilt.release(1);
    tilt.press();
    flush();
    expect(tilt.rotationX()).toBeCloseTo(0);
    expect(tilt.rotationY()).toBe(0);
    expect(tilt.scale()).toBe(0.96);
    tilt.release();
    flush();
    expect(tilt.pressed()).toBe(false);
    expect(tilt.scale()).toBe(1);
    dispose();
  });

  it('clamps fractions, keeps the initial press and ignores other pointers', () => {
    const { tilt, dispose } = createRoot((dispose) => ({ tilt: createPressTilt(), dispose }));
    tilt.press(2, -1, 7);
    tilt.press(0, 1, 8);
    tilt.release(8);
    flush();
    expect(tilt.rotationX()).toBe(7);
    expect(tilt.rotationY()).toBe(7);
    expect(tilt.pressed()).toBe(true);
    tilt.release(7);
    flush();
    expect(tilt.pressed()).toBe(false);
    dispose();
  });
});

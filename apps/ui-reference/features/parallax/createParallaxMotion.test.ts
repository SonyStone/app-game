import { describe, expect, it } from 'vitest';
import { createParallaxMotion } from './createParallaxMotion';

describe('createParallaxMotion', () => {
  it('moves a tenth of the remaining distance each frame by default', () => {
    const motion = createParallaxMotion();
    motion.pointer(1, -1);
    expect(motion.step(200, 100, 0)).toEqual({ x: -2, y: 1 });
    expect(motion.step(200, 100, 16)).toEqual({ x: -3.8, y: 1.9 });
  });

  it('zeros the first tilted sample and re-zeros a later sample past the degree threshold', () => {
    const motion = createParallaxMotion({ frictionX: 1, frictionY: 1, calibrationThreshold: 30 });
    motion.orientation(45, 20, 0);
    expect(motion.step(300, 150, 0)).toEqual({ x: 0, y: 0 });
    motion.orientation(60, 26, 10);
    expect(motion.step(300, 150, 10)).toEqual({ x: -15, y: -3 });
    motion.orientation(80, 26, 20);
    expect(motion.step(300, 150, 20)).toEqual({ x: 0, y: 0 });
  });

  it('clamps each axis before applying friction and layer depth', () => {
    const motion = createParallaxMotion({ limitX: 12, limitY: 5 });
    motion.pointer(10, -10);
    expect(motion.step(200, 100, 0)).toEqual({ x: -1.2000000000000002, y: 0.5 });
  });

  it('supports swapped axes, independent friction, scaling and inversion', () => {
    const motion = createParallaxMotion({ swapAxes: true, invertX: false, frictionX: 1, frictionY: 0.5, scalarX: 20 });
    motion.pointer(1, 0.5);
    expect(motion.step(200, 100, 0)).toEqual({ x: 20, y: -5 });
  });

  it('ignores gyro when disabled and centres on leaving in hover-only mode', () => {
    const motion = createParallaxMotion({ gyroscope: false, hoverOnly: true, frictionX: 1, frictionY: 1 });
    motion.pointer(1, 1);
    motion.orientation(90, 90, 0);
    expect(motion.step(200, 100, 0)).toEqual({ x: -20, y: -10 });
    motion.pointer(1, 1, false);
    expect(motion.step(200, 100, 16)).toEqual({ x: 0, y: 0 });
  });

  it('maps portrait gyro axes and re-calibrates after rotation or a gap in samples', () => {
    const motion = createParallaxMotion({ frictionX: 1, frictionY: 1 });
    motion.orientation(45, 20, 0);
    motion.step(100, 200, 0);
    motion.orientation(60, 23, 10);
    expect(motion.step(100, 200, 10)).toEqual({ x: -1, y: -10 });
    expect(motion.step(200, 100, 16)).toEqual({ x: 0, y: 0 });
    motion.orientation(80, 40, 2000);
    expect(motion.step(200, 100, 2000)).toEqual({ x: 0, y: 0 });
  });

  it('falls back to the pointer when gyro goes stale and clears state on reset', () => {
    const motion = createParallaxMotion({ frictionX: 1, frictionY: 1 });
    motion.pointer(1, 0);
    motion.orientation(45, 20, 0);
    motion.step(200, 100, 0);
    expect(motion.step(200, 100, 1001)).toEqual({ x: -20, y: 0 });
    motion.reset();
    expect(motion.step(200, 100, 1010)).toEqual({ x: 0, y: 0 });
  });
});

import { describe, expect, it } from 'vitest';
import { advanceSuspicion, awarenessHud, insideViewCone, worldToScreen } from './createAwarenessHud';

describe('awareness HUD', () => {
  it('keeps an empty scene clear', () => {
    expect(awarenessHud([])).toMatchObject({ suspicion: 0, barPercent: 0, rimOpacity: 0, seenCount: 0 });
  });

  it('hides eyes at the threshold, but always shows authoritative detection', () => {
    const { eyes } = awarenessHud([
      { suspicion: 0.02, sees: false },
      { suspicion: 0.021, sees: false },
      { suspicion: 0, sees: true }
    ]);
    expect(eyes.map((eye) => eye.visible)).toEqual([false, true, true]);
    expect(eyes[2]).toMatchObject({ state: 'seen', opacity: 0.35 });
  });

  it('uses maximum suspicion rather than a sum and keeps the rim binary', () => {
    const hud = awarenessHud([
      { suspicion: 0.4, sees: false },
      { suspicion: 0.8, sees: false }
    ]);
    expect(hud.barPercent).toBe(80);
    expect(hud.eyes[0].opacity).toBeCloseTo(0.61);
    expect(hud.rimOpacity).toBe(0);
    expect(
      awarenessHud([
        { suspicion: 1, sees: true },
        { suspicion: 1, sees: true }
      ])
    ).toMatchObject({ rimOpacity: 1, seenCount: 2 });
  });

  it('bounds malformed suspicion', () => {
    expect(
      awarenessHud([
        { suspicion: 5, sees: false },
        { suspicion: -1, sees: false },
        { suspicion: NaN, sees: false }
      ]).eyes.map((eye) => eye.opacity)
    ).toEqual([1, 0.35, 0.35]);
  });

  it('reprojects for camera motion and resize while retaining fixed CSS-pixel offsets', () => {
    const camera = { x: 10, y: 20, width: 100, height: 100 };
    const point = { x: 60, y: 70 };
    const offset = { x: -15, y: -48 };
    expect(worldToScreen(point, camera, { width: 200, height: 300 }, offset)).toEqual({ x: 85, y: 102 });
    expect(worldToScreen(point, { ...camera, x: 20 }, { width: 400, height: 300 }, offset)).toEqual({ x: 145, y: 102 });
  });

  it('checks cone direction and range, and clamps elapsed accumulation', () => {
    const watcher = { x: 0, y: 0, angle: 0, halfAngle: Math.PI / 6, range: 50 };
    expect(insideViewCone({ x: 25, y: 0 }, watcher)).toBe(true);
    expect(insideViewCone({ x: -25, y: 0 }, watcher)).toBe(false);
    expect(insideViewCone({ x: 51, y: 0 }, watcher)).toBe(false);
    expect(insideViewCone({ x: 10, y: 20 }, watcher)).toBe(false);
    expect(advanceSuspicion(0, true, 2)).toBe(1);
    expect(advanceSuspicion(1, false, 3)).toBe(0);
    expect(advanceSuspicion(0.5, true, -1)).toBe(0.5);
  });
});

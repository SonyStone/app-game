import { createRoot, flush } from 'solid-js';
import { describe, expect, it } from 'vitest';
import { createAngleRoundness, minorProjection, roundnessFromPoint } from './createAngleRoundness';

describe('rotated roundness projection', () => {
  it.each([0, 30, 45, 90, 135, 270])('ignores major-axis movement at %s degrees', (angle) => {
    const radians = (angle * Math.PI) / 180;
    const dx = 24 * Math.sin(radians) + 70 * Math.cos(radians);
    const dy = 24 * Math.cos(radians) - 70 * Math.sin(radians);
    expect(minorProjection(dx, dy, angle)).toBeCloseTo(24);
    expect(roundnessFromPoint(dx, dy, angle, 48)).toBe(50);
    expect(roundnessFromPoint(-dx, -dy, angle, 48)).toBe(50);
  });

  it('clamps the centre and distant pointers to 1–100%', () => {
    expect(roundnessFromPoint(0, 0, 45, 48)).toBe(1);
    expect(roundnessFromPoint(1000, 1000, 45, 48)).toBe(100);
  });
});

it('owns one pointer, preserves grab offset, and restores cancellation', () => {
  const { model, dispose } = createRoot((dispose) => {
    const model = createAngleRoundness({ geometry: () => ({ x: 0, y: 0, radius: 48 }), angle: 90, roundness: 10 });
    return { model, dispose };
  });
  try {
    const target = document.createElement('button');
    target.hasPointerCapture = () => false;
    const down = (pointerId: number) =>
      model.roundnessHandle.onPointerDown({
        pointerId,
        button: 0,
        clientX: 16,
        clientY: 0,
        currentTarget: target,
        preventDefault() {}
      } as unknown as PointerEvent & { currentTarget: HTMLElement });
    const send = (type: string, pointerId: number, clientX = 16) => {
      const event = new Event(type);
      Object.assign(event, { pointerId, clientX, clientY: 0 });
      window.dispatchEvent(event);
      flush();
    };
    down(1);
    down(2);
    send('pointermove', 2, 40);
    expect(model.roundness()).toBe(10);
    send('pointerup', 2);
    send('pointermove', 1);
    expect(model.roundness()).toBe(10);
    send('pointermove', 1, 28);
    expect(model.roundness()).toBe(35);
    send('pointercancel', 1);
    expect(model.roundness()).toBe(10);
    send('pointermove', 1, 40);
    expect(model.roundness()).toBe(10);
  } finally {
    dispose();
  }
});

it('wraps keyboard angle, clamps roundness, and disposes during a drag', () => {
  const { model, dispose } = createRoot((dispose) => {
    const model = createAngleRoundness({ geometry: () => ({ x: 0, y: 0, radius: 48 }), angle: 359, roundness: 99 });
    return { model, dispose };
  });
  try {
    model.angleHandle.onKeyDown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    model.roundnessHandle.onKeyDown(new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true }));
    flush();
    expect(model.angle()).toBe(0);
    expect(model.roundness()).toBe(100);
    const target = document.createElement('button');
    target.hasPointerCapture = () => true;
    let released = false;
    target.releasePointerCapture = () => {
      released = true;
    };
    model.angleHandle.onPointerDown({
      pointerId: 1,
      button: 0,
      clientX: 68,
      clientY: 0,
      currentTarget: target,
      preventDefault() {}
    } as unknown as PointerEvent & { currentTarget: HTMLElement });
    dispose();
    expect(released).toBe(true);
  } finally {
    dispose();
  }
});

it.each(['lostcapture', 'Escape', 'blur'])('restores angle after %s', (reason) => {
  const { model, dispose } = createRoot((dispose) => ({
    model: createAngleRoundness({ geometry: () => ({ x: 0, y: 0, radius: 48 }), angle: 30 }),
    dispose
  }));
  try {
    const target = document.createElement('button');
    target.hasPointerCapture = () => false;
    model.angleHandle.onPointerDown({
      pointerId: 7,
      button: 0,
      clientX: 68,
      clientY: 0,
      currentTarget: target,
      preventDefault() {}
    } as unknown as PointerEvent & { currentTarget: HTMLElement });
    const move = new Event('pointermove');
    Object.assign(move, { pointerId: 7, clientX: 0, clientY: -68 });
    window.dispatchEvent(move);
    flush();
    expect(model.angle()).toBe(90);
    if (reason === 'lostcapture') {
      model.angleHandle.onLostPointerCapture({ pointerId: 7 } as PointerEvent);
    } else if (reason === 'Escape') {
      model.angleHandle.onKeyDown(new KeyboardEvent('keydown', { key: 'Escape' }));
    } else {
      window.dispatchEvent(new Event('blur'));
    }
    flush();
    expect(model.angle()).toBe(30);
  } finally {
    dispose();
  }
});

import { describe, expect, it } from 'vitest';
import { createDial } from './createDial';

const center = { x: 0, y: 0 };
const at = (degrees: number, radius = 100) => ({
  x: Math.cos((degrees * Math.PI) / 180) * radius,
  y: Math.sin((degrees * Math.PI) / 180) * radius
});
const step = (24 * Math.PI) / 180;

describe('createDial', () => {
  it('retraces the same steps across the angle seam', () => {
    const dial = createDial(center, at(170), step);
    expect(dial.move(at(190))).toBe(0);
    expect(dial.move(at(220))).toBe(2);
    expect(dial.move(at(170))).toBe(0);
    expect(dial.move(at(140))).toBe(-1);
    expect(dial.move(at(220))).toBe(2);
  });

  it('ignores the 16 px dead center and resumes from the last valid angle', () => {
    const dial = createDial(center, at(0), step);
    expect(dial.move(at(180, 15))).toBe(0);
    expect(dial.move(at(30))).toBe(1);
    const inside = createDial(center, center, step);
    expect(inside.move(at(90))).toBe(0);
    expect(inside.move(at(120))).toBe(1);
  });

  it.each([1, -1])('forgets overturn at the %s limit in either direction', (direction) => {
    const dial = createDial(center, at(0), step);
    dial.move(at(direction * 90));
    dial.move(at(direction * 180));
    dial.limit(direction);
    expect(dial.move(at(direction * 160))).toBe(direction);
    expect(dial.move(at(direction * 130))).toBe(0);
  });

  it('accumulates whole revolutions with no negative zero', () => {
    const dial = createDial(center, at(0), step);
    for (let angle = 30; angle <= 390; angle += 30) {
      dial.move(at(angle));
    }
    expect(dial.move(at(400))).toBe(16);
    expect(Object.is(createDial(center, at(0), step).move(at(-1)), -0)).toBe(false);
  });
});

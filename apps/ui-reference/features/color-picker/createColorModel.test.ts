import { createRoot, flush } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import { hexToRgb, hslToRgb, hsvToRgb, rgbToHex, rgbToHsl, rgbToHsv } from './conversions';
import { createColorModel } from './createColorModel';
import { stepTrack } from './createTrack';

describe('colour conversions', () => {
  it('round trips RGB through HSV and HSL without quantizing intermediate channels', () => {
    for (const r of [0, 1, 83, 128, 255]) {
      for (const g of [0, 17, 150, 255]) {
        for (const b of [0, 7, 203, 255]) {
          const rgb = { r, g, b };
          expect(rgbToHex(hsvToRgb(rgbToHsv(rgb)))).toBe(rgbToHex(rgb));
          expect(rgbToHex(hslToRgb(rgbToHsl(rgb)))).toBe(rgbToHex(rgb));
        }
      }
    }
  });

  it('accepts short hex and rejects invalid or partial text', () => {
    expect(hexToRgb(' #AbC ')).toEqual({ r: 170, g: 187, b: 204 });
    expect(hexToRgb('#12345')).toBeUndefined();
    expect(hexToRgb('#gggggg')).toBeUndefined();
  });
});

it('preserves hue through grey and black, including session cancellation', () => {
  const input = vi.fn();
  const commit = vi.fn();
  const { color, dispose } = createRoot((dispose) => ({
    color: createColorModel({ initial: '#0000ff', onInput: input, onCommit: commit }),
    dispose
  }));
  color.begin();
  color.setHex('#888888');
  flush();
  expect(color.hsv().h).toBe(240);
  color.setHex('#000');
  flush();
  expect(color.hsv().h).toBe(240);
  color.setHsv({ ...color.hsv(), s: 1, v: 1 });
  flush();
  expect(color.hex()).toBe('#0000ff');
  color.setHsv({ h: 73, s: 0, v: 0 });
  flush();
  color.cancel();
  flush();
  expect(color.hsv()).toEqual({ h: 240, s: 1, v: 1 });
  expect(commit).not.toHaveBeenCalled();
  expect(input).toHaveBeenLastCalledWith('#0000ff');
  dispose();
});

it('reports live input, commits once and refuses invalid hex without changing state', () => {
  const commit = vi.fn();
  const { color, dispose } = createRoot((dispose) => ({
    color: createColorModel({ initial: '#123456', onCommit: commit }),
    dispose
  }));
  color.begin();
  color.setHsl({ h: 180, s: 1, l: 0.5 });
  flush();
  expect(color.hex()).toBe('#00ffff');
  expect(color.setHex('')).toBe(false);
  color.commit();
  color.commit();
  expect(commit).toHaveBeenCalledExactlyOnceWith('#00ffff');
  dispose();
});

it('steps independent square axes, accelerates Shift and clamps edges', () => {
  expect(stepTrack({ x: 0.5, y: 0.4 }, 'ArrowUp', true, true)).toEqual({ x: 0.5, y: 0.5 });
  expect(stepTrack({ x: 0.5, y: 0.4 }, 'ArrowLeft', false, true)).toEqual({ x: 0.49, y: 0.4 });
  expect(stepTrack({ x: 0.99 }, 'ArrowRight', true)).toEqual({ x: 1 });
  expect(stepTrack({ x: 0 }, 'ArrowDown')).toEqual({ x: 0 });
  expect(stepTrack({ x: 0 }, 'Escape')).toBeUndefined();
});

import { describe, expect, it } from 'vitest';
import { isCutoutPart } from './cutoutPath';

describe('isCutoutPart', () => {
  it('enables translucent cutouts for value sliders, knobs, number readouts, and Zoom/Rotation wells', () => {
    expect(isCutoutPart({ kind: 'value:size' }, 'slider')).toBe(true);
    expect(isCutoutPart({ kind: 'value:opacity' }, 'knob')).toBe(true);
    expect(isCutoutPart({ kind: 'value:layer-opacity' }, 'number')).toBe(true);
    expect(isCutoutPart({ kind: 'action:zoom' }, undefined)).toBe(true);
    expect(isCutoutPart({ kind: 'action:rotation' }, undefined)).toBe(true);
  });

  it('keeps discrete actions, color pickers, pressure graphs, and color-channel spectrum sliders opaque', () => {
    expect(isCutoutPart({ kind: 'action:brush' }, undefined)).toBe(false);
    expect(isCutoutPart({ kind: 'action:undo' }, undefined)).toBe(false);
    expect(isCutoutPart({ kind: 'color:wheel' }, 'disc')).toBe(false);
    expect(isCutoutPart({ kind: 'layers:list' }, undefined)).toBe(false);
    expect(isCutoutPart({ kind: 'value:pen-pressure-curve' }, undefined)).toBe(false);
    expect(isCutoutPart({ kind: 'value:hue' }, 'slider')).toBe(false);
    expect(isCutoutPart({ kind: 'value:saturation' }, 'knob')).toBe(false);
    expect(isCutoutPart({ kind: 'value:brightness' }, 'slider')).toBe(false);
    expect(isCutoutPart({ kind: 'value:hue' }, 'number')).toBe(true);
  });
});

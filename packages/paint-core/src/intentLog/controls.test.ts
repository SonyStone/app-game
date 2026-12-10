import { expect, it } from 'vitest';
import { wholeSelection } from '../selectionMask';
import { parseIntentControls } from './controls';

it('validates decoded control values and discards keys outside the capture contract', () => {
  const controls = {
    viewport: { pixelView: { smooth: true, grid: false }, maskOverlay: false, maskPaint: 'hide', primaryAttached: false },
    selection: { selection: wholeSelection, selectionAnimate: true, editingSelection: true },
    stroke: { liveTail: true, adaptiveQuality: true, resources: [], replacing: true }
  };
  expect(parseIntentControls(controls)).toEqual({
    viewport: { pixelView: { smooth: true, grid: false }, maskOverlay: false, maskPaint: 'hide' },
    selection: { selection: wholeSelection, selectionAnimate: true },
    stroke: { liveTail: true, adaptiveQuality: true, resources: [] }
  });
  expect(() => parseIntentControls({ ...controls, viewport: { ...controls.viewport, maskPaint: 'invalid' } })).toThrow();
});

import { createRoot, createSignal, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { createColorWheel } from './createColorWheel';

it('reports live colour separately from settle and keeps distinct keyboard mappings', () => {
  const { picker, color, onChange, onSettle, dispose } = createRoot((dispose) => {
    const [color, setColor] = createSignal('#808080');
    const onChange = vi.fn(setColor);
    const onSettle = vi.fn();
    const picker = createColorWheel({ color, onChange, onSettle });
    return { picker, color, onChange, onSettle, dispose };
  });
  picker.pickRing({ x: 99, y: 0 });
  flush();
  expect(picker.hsv().h).toBe(90);
  expect(color()).toBe('#808080');
  expect(onChange).toHaveBeenCalledOnce();
  expect(onSettle).not.toHaveBeenCalled();
  picker.step('ring', 'ArrowRight', true);
  flush();
  expect(picker.hsv().h).toBe(100);
  expect(picker.step('ring', 'ArrowUp')).toBe(false);
  picker.step('triangle', 'ArrowRight', true);
  flush();
  expect(picker.hsv().s).toBeCloseTo(0.1);
  expect(picker.hsv().h).toBe(100);
  picker.settle();
  expect(onSettle).toHaveBeenCalledOnce();
  dispose();
});

it('preserves requested disk position while the emitted pick clamps to its mask', () => {
  const { picker, dispose } = createRoot((dispose) => {
    const [color, setColor] = createSignal('#c17c42');
    const picker = createColorWheel({ color, onChange: setColor, onSettle: () => {} });
    return { picker, dispose };
  });
  picker.pickDisk({ x: 0.95, y: 0 });
  flush();
  expect(picker.requested()).toEqual({ x: 0.95, y: 0 });
  expect(picker.wheel().s).toBeLessThan(0.95);
  expect(Number.isFinite(picker.wheel().h)).toBe(true);
  dispose();
});

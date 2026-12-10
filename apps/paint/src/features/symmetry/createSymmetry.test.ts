// @vitest-environment jsdom
import { defaultPaintSymmetry, type PaintSymmetry } from '@app-game/paint-core/symmetry';
import { createRoot, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { createSymmetry } from './createSymmetry';

it('restores vertical after selecting Off on a saved Mandala and recenters when already Off', () => {
  const saved: PaintSymmetry = { ...defaultPaintSymmetry(), mode: 'mandala', x: 40, y: -20 };
  const features = { symmetry: saved };
  const send = vi.fn();
  const { symmetry, dispose } = createRoot((dispose) => ({
    symmetry: createSymmetry({ features: () => features, canUpdate: () => true, send }),
    dispose
  }));
  const viewCenter = { x: 120, y: 30 };

  try {
    expect(symmetry.symmetry()).toEqual(saved);
    expect(symmetry.setMode('off', viewCenter)).toBe(true);
    expect(symmetry.symmetry()).toMatchObject({ mode: 'off', x: saved.x, y: saved.y });

    expect(symmetry.toggle(viewCenter)).toBe(true);
    flush();
    expect(symmetry.symmetry()).toMatchObject({ mode: 'vertical', ...viewCenter });

    expect(symmetry.setMode('off', viewCenter)).toBe(true);
    flush();
    const newViewCenter = { x: -60, y: 15 };
    expect(symmetry.setMode('off', newViewCenter)).toBe(true);
    flush();
    const recentered = { ...saved, mode: 'off', ...newViewCenter };
    expect(symmetry.symmetry()).toEqual(recentered);
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ command: recentered }));
  } finally {
    dispose();
  }
});

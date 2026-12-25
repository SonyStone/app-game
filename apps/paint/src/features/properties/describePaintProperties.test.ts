import { defaultBrush } from '@app-game/paint-core/brush';
import { defaultCamera } from '@app-game/paint-core/camera';
import { defaultPaintSymmetry } from '@app-game/paint-core/symmetry';
import { createRoot } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { brushSettingDefinitions } from './brushSettingProperties';
import { formatPropertyKey } from './propertyKey';
import { createPaintProperties, describePaintProperties } from './createPaintProperties';

it('describes the session properties and the keyed templates without owners, DOM, GPU or a Solid owner', () => {
  const facts = describePaintProperties();

  expect(facts.map((entry) => entry.key)).toEqual([
    'brush.size',
    'brush.opacity',
    'color.value',
    'color.background',
    'view.zoom',
    'view.angle',
    'view.mirrored',
    'view.fullscreen',
    'symmetry.mode',
    ...brushSettingDefinitions.map(({ address }) => formatPropertyKey(address)),
    'layer[id].name',
    'layer[id].visible',
    'layer[id].opacity',
    'layer[id].fill',
    'layer[id].blend',
    'layer[id].alphaLock',
    'layer[id].clipping'
  ]);
  expect(JSON.parse(JSON.stringify(facts))).toEqual(facts);
  // A hint or availability that needs live owners is marked, not evaluated.
  expect(facts.find((entry) => entry.key === 'brush.size')).toMatchObject({
    available: true,
    ui: { min: 1, curve: 'log', dynamic: ['max', 'saved'] }
  });
  expect(facts.find((entry) => entry.key === 'brush.size')?.ui).not.toHaveProperty('max');
  expect(facts.find((entry) => entry.key === 'symmetry.mode')).toMatchObject({ available: 'dynamic' });
  expect(facts.find((entry) => entry.key === 'brush.setting[spacing]')).toMatchObject({
    scope: { kind: 'session' },
    writeOperator: 'brush.setSetting',
    available: 'dynamic',
    ui: { label: 'Tip spacing', unit: '%', step: 1, dynamic: ['min', 'max', 'points', 'saved'] }
  });
  expect(facts.find((entry) => entry.key === 'brush.setting[catch-up]')).toMatchObject({
    schema: { type: 'boolean' },
    ui: { label: expect.any(String) }
  });
  expect(facts.find((entry) => entry.key === 'layer[id].opacity')).toMatchObject({
    scope: { kind: 'layerId' },
    writeOperator: 'layer.action',
    undo: 'document-step',
    commit: 'on-release',
    ui: { min: 0, max: 100 }
  });
});

it('agrees with the live registry on keys, schemas, scopes and policies', () => {
  createRoot((dispose) => {
    try {
      const properties = createPaintProperties({
        tools: { brush: defaultBrush, updateBrush: vi.fn() },
        camera: { camera: defaultCamera },
        symmetry: { symmetry: defaultPaintSymmetry, setMode: vi.fn(() => true) },
        canUpdateSymmetry: () => true,
        brushSettings: { view: () => undefined, latest: () => undefined, edit: vi.fn(async () => ({ status: 'published' as const })) },
        fullscreen: { isActive: () => false }
      }, { state: () => ({ nodes: [] }) });
      const live = properties.describe();
      const facts = describePaintProperties();

      expect(live.map((entry) => entry.key)).toEqual(facts.map((entry) => entry.key));
      for (const [index, entry] of live.entries()) {
        const { path, capabilities, schema, scope, persistence, undo, commit, writeOperator } = facts[index]!;
        expect(entry, entry.key).toMatchObject(
          JSON.parse(JSON.stringify({ path, capabilities, schema, scope, persistence, undo, commit, writeOperator }))
        );
        expect('writeOperator' in entry, entry.key).toBe(writeOperator !== undefined);
      }
    } finally {
      dispose();
    }
  });
});

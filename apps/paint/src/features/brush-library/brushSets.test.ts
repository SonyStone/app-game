import { describe, expect, it } from 'vitest';
import type { BrushPreset } from './brushPresets';
import { brushAfter, brushCopies, brushSets, rootGroupId, setOf } from './brushSets';

const preset = (id: string, extra: Partial<BrushPreset> = {}): BrushPreset => ({
  id,
  name: id,
  settings: {},
  resourceIds: [],
  ...extra
});

describe('brushSets', () => {
  const presets = [
    preset('round', { builtIn: true }),
    preset('eraser', { builtIn: true }),
    preset('kyle-root', { source: 'abr:Megapack.abr#0', groupPath: ['Megapack'] }),
    preset('kyle-pencil', { source: 'abr:Megapack.abr#1', groupPath: ['Megapack', 'Drawing Box'] }),
    preset('kyle-ink', { source: 'abr:Megapack.abr#2', groupPath: ['Megapack', 'Inkers', 'Fine'] }),
    preset('kyle-pencil-2', { source: 'abr:Megapack.abr#3', groupPath: ['Megapack', 'Drawing Box'] }),
    preset('mine')
  ];

  it('puts starred brushes first without making Favorites the home of the brush in use', () => {
    const sets = brushSets(presets, ['round'], ['mine', 'gone', 'round']);
    expect(sets[0]).toMatchObject({ id: 'favorites', name: 'Favorites' });
    expect(sets[0]!.presets.map(({ id }) => id)).toEqual(['mine', 'round']);
    expect(setOf(sets, 'round')).toBe('basic');
  });

  it('groups recent, built-in, root groups with nested subgroup sections, and own brushes', () => {
    const sets = brushSets(presets, ['mine', 'gone', 'round']);
    expect(sets.map((set) => [set.id, set.kind, set.name, set.presets.map(({ id }) => id)])).toEqual([
      ['recent', 'recent', 'Recent', ['mine', 'round']],
      ['basic', 'basic', 'Basic', ['round', 'eraser']],
      [rootGroupId('Megapack'), 'group', 'Megapack', ['kyle-root', 'kyle-pencil', 'kyle-ink', 'kyle-pencil-2']],
      ['mine', 'mine', 'My brushes', ['mine']]
    ]);

    const megapack = sets.find((set) => set.id === rootGroupId('Megapack'))!;
    expect(megapack.sections.map((section) => [section.label, section.presets.map(({ id }) => id)])).toEqual([
      ['', ['kyle-root']],
      ['Drawing Box', ['kyle-pencil', 'kyle-pencil-2']],
      ['Inkers / Fine', ['kyle-ink']]
    ]);
  });

  it('leaves out empty sets but keeps the built-in one', () => {
    expect(brushSets([preset('round', { builtIn: true })], []).map((set) => set.id)).toEqual(['basic']);
    expect(brushSets([], []).map((set) => set.id)).toEqual(['basic']);
  });

  it('opens on the root group holding the preset, not on Recent', () => {
    const sets = brushSets(presets, ['kyle-ink']);
    expect(setOf(sets, 'kyle-ink')).toBe(rootGroupId('Megapack'));
    expect(setOf(sets, 'unknown')).toBe('basic');
  });

  it('steps through the brushes of a set as it lists them, round its ends and past missing ones', () => {
    expect(brushAfter(presets, 'kyle-root', 1)).toBe('kyle-pencil');
    expect(brushAfter(presets, 'kyle-pencil', 1)).toBe('kyle-pencil-2');
    expect(brushAfter(presets, 'kyle-ink', 1)).toBe('kyle-root');
    expect(brushAfter(presets, 'kyle-root', -1)).toBe('kyle-ink');
    expect(brushAfter(presets, 'mine', 1)).toBe('mine');
    const broken = presets.map((entry) => (entry.id === 'kyle-pencil' ? { ...entry, unavailable: 'Its images are gone.' } : entry));
    expect(brushAfter(broken, 'kyle-root', 1)).toBe('kyle-pencil-2');
  });

  it('names the brushes of an import without groups after its file, apart from the user’s own', () => {
    const sets = brushSets([preset('razor', { source: 'abr:manga.abr#0' }), preset('saved', { derivedFrom: 'razor' })], []);
    expect(sets.slice(1).map(({ id, name, presets }) => [id, name, presets.map(({ id }) => id)])).toEqual([
      [rootGroupId('manga'), 'manga', ['razor']],
      ['mine', 'My brushes', ['saved']]
    ]);
  });

  it('shows a brush imported twice once, by its place in the pack, unless one of them was changed', () => {
    const settings = { size: 4, engine: { id: 'abr', settings: { values: { tool: { type: 'SmTl' } } } } };
    const old = preset('old', { name: 'Ink', source: 'abr:pack.abr#1', settings: structuredClone(settings) });
    const grouped = preset('grouped', { name: 'Ink', source: 'abr:pack.abr#1', settings, groupPath: ['pack', 'Inks'] });
    const next = preset('next', { source: 'abr:pack.abr#2', groupPath: ['pack', 'Inks'] });
    expect([...brushCopies([old, grouped, next])]).toEqual([['old', 'grouped']]);
    expect(brushAfter([old, grouped, next], 'old', 1)).toBe('next');
    expect(brushCopies([{ ...old, settings: { ...settings, size: 5 } }, grouped]).size).toBe(0);
    expect(brushCopies([{ ...old, name: 'My ink' }, grouped]).size).toBe(0);
  });
});

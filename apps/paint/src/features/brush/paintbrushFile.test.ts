import { readArchive, writeArchive } from '@app-game/paint-core/paintbrush/archive';
import { patch } from '@app-game/paint-core/paintbrush/document';
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { createRoot } from 'solid-js';
import { expect, it } from 'vitest';
import { createBrushLibrary, loadPaintbrushFile } from '../brush-library';
import { createBrushTools } from './createBrushTools';

const { exportPaintbrush, importPaintbrush } = await loadPaintbrushFile();

it('imports a built-in as a copy and preserves raw metadata through rename, shared size and Save As', async () => {
  const { library, tools } = createRoot(() => {
    const library = createBrushLibrary({});
    return { library, tools: createBrushTools({ library }) };
  });
  const file = 'brushes/round.json';
  const manifest =
    '{"format":"paintbrush","version":[1,0],"minReader":[1,0],"private":900719925474099312345,"brushes":[{"file":"' +
    file +
    '","folder":"Ink","other":900719925474099312346}]}';
  const original = fixture('soft-round').replace(
    '"hardness": 0.65',
    '"private":900719925474099312347,"hardness": 0.65'
  );
  const text = patch(original, '/definition/extensions', {
    'example.data.v1': { value: 'private/data', impact: 'metadata' }
  });
  const bytes = writeArchive(manifest, new Map([[file, text]]), new Map([['private/data', Uint8Array.of(42)]]));
  expect((await importPaintbrush(bytes, library)).rejected).toEqual([]);
  const copy = library.presets().at(-1)!;
  expect(copy.id).not.toBe('builtin:soft-round');
  expect(copy.derivedFrom).toBe('builtin:soft-round');
  library.update(copy.id, { name: 'Renamed' });
  tools.setSharedSize(true);
  tools.updateBrush({ size: 87 });
  tools.selectPreset(copy.id, 'brush');
  tools.updateBrush({ hardness: 0.4 });
  tools.savePreset();
  const saved = tools.savePresetAs('Saved copy', ['tip', 'size']);
  expect(saved.settings.size).toBe(87);
  expect(saved.derivedFrom).toBe(copy.id);
  for (const preset of [library.find(copy.id)!, saved]) {
    const restored = await readArchive(await exportPaintbrush(preset, []));
    if (restored.status !== 'editable') {
      throw new Error(restored.reason);
    }
    expect(restored.manifestText).toContain('900719925474099312346');
    const doc = restored.brushes[0]!;
    expect(doc.text).toContain('900719925474099312347');
    expect(doc.view.id).toBe(preset.id);
    expect(doc.view.derivedFrom).toBe(preset.derivedFrom);
    expect(doc.view.name).toBe(preset.name);
    expect(doc.view.definition.tips.round!.hardness).toBe(0.4);
    expect(doc.view.definition.extensions).toHaveProperty(['example.data.v1']);
    expect(restored.files.get('private/data')).toEqual(Uint8Array.of(42));
  }
});

function fixture(name: string) {
  return readFileSync(
    new URL('../../../../../packages/paint-core/tests/paintbrush/' + name + '.json', import.meta.url),
    'utf8'
  );
}

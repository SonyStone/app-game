import { readFileSync } from 'node:fs';
import { createRoot } from 'solid-js';
import { expect, it } from 'vitest';
import { builtInPresets } from './brushPresets';
import { createBrushLibrary } from './createBrushLibrary';
import { importBrushFile } from './importBrushFile';
import { exportPaintbrush } from './paintbrushFile';

it('imports a .paintbrush file and reports its newly added preset id', async () => {
  const library = createRoot(() => createBrushLibrary({}));
  const bytes = await exportPaintbrush(builtInPresets[1]!, []);
  const file = new File([bytes], 'hard-ink.paintbrush');

  const result = await importBrushFile(file, library);

  expect(result.rejected).toEqual([]);
  expect(result.importedIds).toHaveLength(1);
  expect(library.find(result.importedIds[0]!)?.name).toBe(builtInPresets[1]!.name);
});

it('imports brushes directly from a Photoshop .abr file into the Imported set', async () => {
  const library = createRoot(() => createBrushLibrary({}));
  const abrBytes = readFileSync(new URL('../../../../../packages/abr-parser/files/Basic_3.abr', import.meta.url));
  const file = new File([abrBytes], 'Basic_3.abr');

  const result = await importBrushFile(file, library);

  expect(result.importedIds.length).toBeGreaterThan(0);
  const imported = result.importedIds.map((id) => library.find(id)!);
  expect(imported.every((preset) => preset.source?.startsWith('abr:Basic_3.abr#'))).toBe(true);
});

it('rejects a corrupt .abr file with an error', async () => {
  const library = createRoot(() => createBrushLibrary({}));
  const file = new File([new Uint8Array([1, 2, 3, 4])], 'broken.abr');

  await expect(importBrushFile(file, library)).rejects.toThrow();
});

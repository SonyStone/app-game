import type { BrushResource } from '@app-game/abr-paint/resources';
import { errorMessage } from '@app-game/solid-gpu/errors';
import type { BrushPreset } from './brushPresets';
import type { BrushLibrary } from './createBrushLibrary';
import { importPaintbrush } from './paintbrushFile';

/** Outcome of importing one `.paintbrush` or `.abr` file into a brush library. */
export type ImportBrushResult = {
  /** Number of brushes added to the library. */
  imported: number;
  /** Ids of presets added to the library, in file order. */
  importedIds: string[];
  /** Human-readable reasons for any individual brushes skipped inside the file. */
  rejected: string[];
};

/**
 * Imports a `.paintbrush` archive or Photoshop `.abr` file into `library` in one step.
 *
 * `.abr` parsing and conversion load lazily so cold startup stays free of ABR WASM. Throws when a file contains no
 * importable brushes or fails validation; partial `.abr` files commit every valid brush and return the skipped ones in
 * `rejected`.
 */
export async function importBrushFile(
  file: File,
  library: Pick<BrushLibrary, 'presets' | 'addImported'>
): Promise<ImportBrushResult> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (file.name.toLowerCase().endsWith('.abr')) {
    return importAbrBytes(bytes, file.name, library);
  }

  const before = new Set(library.presets().map((preset) => preset.id));
  const { rejected } = await importPaintbrush(bytes, library);
  const importedIds = library
    .presets()
    .map((preset) => preset.id)
    .filter((id) => !before.has(id));
  return { imported: importedIds.length, importedIds, rejected };
}

/** Parses raw `.abr` bytes, converts every supported brush into a Paint document and adds the batch atomically. */
export async function importAbrBytes(
  bytes: Uint8Array,
  fileName: string,
  library: Pick<BrushLibrary, 'presets' | 'addImported'>
): Promise<ImportBrushResult> {
  const [{ initAbr }, { loadBrushLibrary }, { convertAbr }] = await Promise.all([
    import('@app-game/abr-parser'),
    import('@app-game/abr-brush/library'),
    import('./abrPresetDocument')
  ]);
  await initAbr();
  const { brushes } = loadBrushLibrary(bytes);
  if (brushes.length === 0) {
    throw new Error(`No brushes found in “${fileName}”.`);
  }

  const accepted: { preset: BrushPreset; resources: readonly BrushResource[] }[] = [];
  const rejected: string[] = [];

  for (const [index, asset] of brushes.entries()) {
    try {
      const converted = await convertAbr(asset);
      accepted.push({
        preset: {
          ...converted.preset,
          id: crypto.randomUUID(),
          source: `abr:${fileName}#${index}`
        },
        resources: converted.resources
      });
    } catch (cause) {
      rejected.push(`${asset.name}: ${errorMessage(cause)}`);
    }
  }

  if (accepted.length === 0) {
    throw new Error(rejected.join('\n') || `Could not import brushes from “${fileName}”.`);
  }

  const before = new Set(library.presets().map((preset) => preset.id));
  await library.addImported(accepted);
  const importedIds = library
    .presets()
    .map((preset) => preset.id)
    .filter((id) => !before.has(id));
  return { imported: importedIds.length, importedIds, rejected };
}

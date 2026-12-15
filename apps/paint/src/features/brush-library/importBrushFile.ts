import { loadBrushLibrary, type BrushLibrary as AbrFileLibrary } from '@app-game/abr-brush/library';
import type { BrushResource } from '@app-game/abr-paint/resources';
import { initAbr } from '@app-game/abr-parser';
import { errorMessage } from '@app-game/solid-gpu/errors';
import { convertAbr } from './abrPresetDocument';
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
 * This module loads lazily so cold startup stays free of ABR WASM. Throws when a file contains no importable brushes
 * or fails validation; partial `.abr` files commit every valid brush and return the skipped ones in `rejected`.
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

/**
 * Parses raw `.abr` bytes, converts every supported brush into a Paint document with its folder `groupPath`, and adds
 * the batch atomically.
 */
export async function importAbrBytes(
  bytes: Uint8Array,
  fileName: string,
  library: Pick<BrushLibrary, 'presets' | 'addImported'>
): Promise<ImportBrushResult> {
  await initAbr();
  const { brushes, hierarchy } = loadBrushLibrary(bytes);
  if (brushes.length === 0) {
    throw new Error(`No brushes found in “${fileName}”.`);
  }

  const groupPaths = resolveAbrGroupPaths(fileName, brushes.length, hierarchy);
  const accepted: { preset: BrushPreset; resources: readonly BrushResource[] }[] = [];
  const rejected: string[] = [];

  for (const [index, asset] of brushes.entries()) {
    try {
      const converted = await convertAbr(asset);
      accepted.push({
        preset: {
          ...converted.preset,
          id: crypto.randomUUID(),
          source: `abr:${fileName}#${index}`,
          groupPath: groupPaths[index]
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

/**
 * Resolves the `[rootGroup, ...subgroups]` path for every brush in an `.abr` file from its parsed `hierarchy`.
 *
 * The file name (without `.abr`) is always the root group, and every nested `group` in `hierarchy` becomes a subgroup
 * under it in exact file order. Brushes outside any folder, or in flat `.abr` files without `hierarchy`, receive
 * `[rootGroup]`.
 */
export function resolveAbrGroupPaths(
  fileName: string,
  brushCount: number,
  hierarchy: AbrFileLibrary['hierarchy']
): readonly (readonly string[])[] {
  const root = rootGroupName(fileName);
  const paths: (readonly string[])[] = [];
  const stack: string[] = [];

  for (const item of hierarchy) {
    if (item.kind === 'group') {
      const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : 'Group';
      stack.push(name);
    } else if (item.kind === 'groupEnd') {
      stack.pop();
    } else if (item.kind === 'preset' && paths.length < brushCount) {
      paths.push([root, ...stack]);
    }
  }

  while (paths.length < brushCount) {
    paths.push([root]);
  }

  return paths;
}

/** Strips a trailing `.abr` extension to form the root group label for an imported brush pack. */
function rootGroupName(fileName: string) {
  const stripped = fileName.replace(/\.abr$/i, '').trim();
  return stripped || 'Brushes';
}

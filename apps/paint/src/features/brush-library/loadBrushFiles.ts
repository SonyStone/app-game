/** Returns the ABR preset conversion module. The brush-library index also imports it eagerly for coverageMap. */
export function loadAbrConversion() {
  return import('./abrPresetDocument');
}

/**
 * Loads `.paintbrush` archive import and export (`importPaintbrush`, `exportPaintbrush`) on first use; the archive
 * code is a chunk of its own that the editor loads only for a brush file.
 */
export function loadPaintbrushFile() {
  return import('./paintbrushFile');
}

/** Loads unified `.paintbrush` / `.abr` file import on first use. */
export function loadBrushFileImport() {
  return import('./importBrushFile');
}

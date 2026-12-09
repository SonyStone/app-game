/**
 * Loads ABR preset conversion (`convertAbr`, `resolveDraft`, `resolveAbrText`, …) when a feature first needs it.
 * Callers outside the brush library use this instead of a static import, so the conversion can stay out of the
 * editor's first load.
 */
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

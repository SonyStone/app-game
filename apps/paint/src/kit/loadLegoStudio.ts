/**
 * Loads the LEGO studio on demand so a Lab page that never opens it does not download LEGO. It lives in a module of
 * its own: one that also re-exports session parts would make every importer load those parts.
 *
 * @returns The `LegoStudio` component.
 */
export function loadLegoStudio() {
  return import('../variants/lego').then(({ LegoStudio }) => LegoStudio);
}

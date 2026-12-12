import type { PsdNewDocumentContext } from '@app-game/psd';
import { readFile } from 'node:fs/promises';

/** Captured first-save metadata for a three-layer drawing, including the editor's actual sRGB profile. */
export async function threeLayerContext(): Promise<PsdNewDocumentContext> {
  const fixtures: { id: string; context: Omit<PsdNewDocumentContext, 'profile'> }[] = JSON.parse(
    await readFile(new URL('../../src/fixtures/psdExport.json', import.meta.url), 'utf8')
  );
  const fixture = fixtures.find(item => item.id === 'linear-overlay-opaque')!;
  const profile = new Uint8Array(await readFile(new URL('../../src/assets/sRGB.icc', import.meta.url)));
  return { ...fixture.context, profile };
}

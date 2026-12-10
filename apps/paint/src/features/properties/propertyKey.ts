import { layerPropertyFieldSchema, type PropertyAddress } from './propertyAddress.mjs';

/**
 * Reads a legacy key without interpreting any characters inside an ID. In a live session a layer actually named
 * `id` takes precedence over the old template spelling. Callers resolve scalar and brush setting IDs in their registry.
 */
export function parsePropertyKey(key: string, hasLayer: (id: string) => boolean = () => false): PropertyAddress | undefined {
  if (key.startsWith('layer[')) {
    const end = key.lastIndexOf('].');
    const layerId = key.slice(6, end);
    const field = layerPropertyFieldSchema.safeParse(key.slice(end + 2));
    if (end <= 6 || !field.success) {
      return undefined;
    }

    return { kind: 'layer', layerId: layerId === 'id' && !hasLayer(layerId) ? null : layerId, field: field.data };
  }

  if (key.startsWith('brush.setting[')) {
    const settingId = key.slice(14, -1);
    return key.endsWith(']') && settingId ? { kind: 'brush-setting', settingId } : undefined;
  }

  return key ? { kind: 'scalar', key } : undefined;
}

/** Formats the exact legacy spelling, including the ambiguous `layer[id]` spelling for templates. */
export function formatPropertyKey<Key extends string>(address: { readonly kind: 'scalar'; readonly key: Key }): Key;
export function formatPropertyKey<Id extends string>(address: { readonly kind: 'brush-setting'; readonly settingId: Id }): `brush.setting[${Id}]`;
export function formatPropertyKey<Id extends string | null, Field extends string>(
  address: { readonly kind: 'layer'; readonly layerId: Id; readonly field: Field }
): `layer[${Id extends null ? 'id' : Id}].${Field}`;
export function formatPropertyKey(address: PropertyAddress): string;
export function formatPropertyKey(address: PropertyAddress): string {
  switch (address.kind) {
    case 'scalar':
      return address.key;
    case 'layer':
      return `layer[${address.layerId ?? 'id'}].${address.field}`;
    case 'brush-setting':
      return `brush.setting[${address.settingId}]`;
  }
}

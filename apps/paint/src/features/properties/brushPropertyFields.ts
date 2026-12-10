import type { BrushField } from '../brush/brushFieldWrites';
import { path } from './propertyPath';

/**
 * Maps a scalar brush path to the field versioned by the brush tools. A studio setting can patch multiple fields,
 * depending on the current brush. For those writes the settings editor computes the preset fields and JSON Pointers
 * from the actual patch before it records the write.
 */
export function brushFieldForProperty<Key extends keyof typeof fields>(address: { kind: 'scalar'; key: Key }) {
  return fields[address.key];
}

const fields = {
  [path.brush.size.key]: 'size',
  [path.brush.opacity.key]: 'opacity',
  [path.color.value.key]: 'tools.color',
  [path.color.background.key]: 'tools.backgroundColor'
} as const satisfies Record<string, BrushField>;

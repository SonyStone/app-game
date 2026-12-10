import { planes, type DocumentNode, type TileChange } from '../document';

/** Includes changed properties and order, along with the affected pixel or mask planes. */
export function dirtyDocumentLayers(
  before: readonly DocumentNode[],
  after: readonly DocumentNode[],
  changes: readonly Pick<TileChange, 'layerId'>[] = [],
  replacing = false
): string[] {
  const dirty = new Set(changes.map(({ layerId }) => layerId));
  if (before !== after) {
    const previous = new Map(before.map((node) => [node.id, node]));
    const next = new Map(after.map((node) => [node.id, node]));
    const previousOrder = before.filter(({ id }) => next.has(id));
    const nextOrder = after.filter(({ id }) => previous.has(id));
    for (const [index, node] of nextOrder.entries()) {
      if (previousOrder[index]?.id !== node.id) {
        dirty.add(node.id);
      }
    }

    for (const node of after) {
      if (!sameProperties(previous.get(node.id), node)) {
        dirty.add(node.id);
      }
      const oldMask = previous.get(node.id)?.mask;
      if (oldMask?.id !== node.mask?.id) {
        dirty.add(node.id);
        if (oldMask) {
          dirty.add(oldMask.id);
        }
      }
      if (node.mask && !sameProperties(oldMask, node.mask)) {
        dirty.add(node.mask.id);
      }
    }
    for (const node of before) {
      if (!next.has(node.id)) {
        dirty.add(node.id);
        if (node.mask) {
          dirty.add(node.mask.id);
        }
      }
    }
  }

  if (replacing) {
    const previous = planes(before);
    for (const [id, tiles] of planes(after)) {
      const old = previous.get(id);
      if (!old || old.size !== tiles.size || [...tiles].some(([key, tile]) => old.get(key) !== tile)) {
        dirty.add(id);
      }
    }
  }

  return [...dirty];
}

function sameProperties(before: object | undefined, after: object) {
  if (before === after) {
    return true;
  }
  if (!before) {
    return false;
  }

  const properties = (value: object) => Object.entries(value).filter(([key]) => key !== 'tiles' && key !== 'mask');
  const prior = new Map(properties(before));
  const latter = properties(after);
  return prior.size === latter.length && latter.every(([key, value]) => prior.get(key) === value);
}

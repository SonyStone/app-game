import type { Place } from 'solid-nest';

/** A layer or a group. Only groups own children. Keys are unique across the outline. */
export type Layer = {
  key: string;
  name: string;
  type: 'group' | 'brush';
  children: Layer[];
};

/** Finds a layer, including the root group. */
export function findLayer(root: Layer, key: string): Layer | undefined {
  if (root.key === key) {
    return root;
  }

  for (const child of root.children) {
    const found = findLayer(child, key);
    if (found) {
      return found;
    }
  }
}

/**
 * Moves top-level selected subtrees in document order. Returns false without mutation for
 * missing destinations, invalid anchors, or a destination inside a moved subtree.
 */
export function moveLayers(root: Layer, keys: readonly string[], place: Place<string>): boolean {
  const parent = findLayer(root, place.parent);
  if (!parent || parent.type !== 'group') {
    return false;
  }

  const moved: Layer[] = [];
  const collect = (node: Layer) => {
    for (const child of node.children) {
      if (keys.includes(child.key)) {
        moved.push(child);
      } else {
        collect(child);
      }
    }
  };
  collect(root);

  if (!moved.length || moved.some((node) => findLayer(node, parent.key))) {
    return false;
  }

  if (place.before !== null && !parent.children.some((node) => node.key === place.before && !keys.includes(node.key))) {
    return false;
  }

  removeLayers(
    root,
    moved.map((node) => node.key)
  );
  const index =
    place.before === null ? parent.children.length : parent.children.findIndex((node) => node.key === place.before);
  parent.children.splice(index, 0, ...moved);
  return true;
}

/** Removes selected subtrees, including their descendants. */
export function removeLayers(root: Layer, keys: readonly string[]): void {
  root.children = root.children.filter((child) => !keys.includes(child.key));
  for (const child of root.children) {
    removeLayers(child, keys);
  }
}

/** Small, repeatable layer panel used by the live demo and reset button. */
export function initialTree(): Layer {
  return {
    key: 'root',
    name: 'Layers',
    type: 'group',
    children: [
      {
        key: 'artwork',
        name: 'Artwork',
        type: 'group',
        children: [
          { key: 'ink', name: 'Ink', type: 'brush', children: [] },
          { key: 'shade', name: 'Shade', type: 'brush', children: [] }
        ]
      },
      { key: 'archive', name: 'Archive', type: 'group', children: [] },
      { key: 'paper', name: 'Paper', type: 'brush', children: [] }
    ]
  };
}

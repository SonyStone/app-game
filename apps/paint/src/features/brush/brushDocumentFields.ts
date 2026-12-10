import { patch, unpatch } from '@app-game/paint-core/paintbrush/document';

/**
 * A field of a brush document, addressed by its JSON Pointer: every leaf of the document's JSON, that is a value that
 * is neither an object nor an array, an array as a whole, or an empty object; and every object, as the subtree a
 * removal takes out whole. The Photoshop groups, the dual brush, the texture and the dynamics of a document are fields
 * like this, so two edits of different groups write different fields. A write of an object writes the fields within it
 * too (see `createBrushFieldWrites`).
 */
export type BrushDocumentField = `/${string}`;

/** Marks a field to remove in {@link putDocumentFields}. */
export const removed: unique symbol = Symbol('removed');

/** The fields of the document `text` with their values. Throws when `text` is not JSON. */
export function documentFields(text: string): Map<BrushDocumentField, unknown> {
  const fields = new Map<BrushDocumentField, unknown>();
  leaves(JSON.parse(text) as unknown, '', fields);
  return fields;
}

/**
 * The fields whose values differ between the documents `before` and `after`, with their values in `after`: each leaf
 * `after` changes or adds, and, as {@link removed}, each member `before` has and `after` lacks, a whole object taken out
 * as one field. Every field of `after` without `before`. Throws when either text is not JSON.
 */
export function documentChanges(before: string | undefined, after: string): Map<BrushDocumentField, unknown> {
  const changes = new Map<BrushDocumentField, unknown>();
  const next = JSON.parse(after) as unknown;
  if (before === undefined) {
    leaves(next, '', changes);
  } else {
    diff(JSON.parse(before) as unknown, next, '', changes);
  }

  return changes;
}

/**
 * The document `text` with each field of `fields` set to its value or, for {@link removed}, taken out with all it
 * holds. A field whose parent the document lacks, or holds as another kind of value, gets the objects on the way.
 * Untouched parts of the text keep their spelling. Throws when `text` is not JSON or a value cannot be written as JSON.
 */
export function putDocumentFields(text: string, fields: ReadonlyMap<BrushDocumentField, unknown>): string {
  const entries = [...fields];
  // Removals first, deepest first, so a removed field never takes away a parent a later write creates.
  const removals = entries.filter(([, value]) => value === removed).sort(([a], [b]) => depth(b) - depth(a));
  const writes = entries.filter(([, value]) => value !== removed).sort(([a], [b]) => depth(a) - depth(b));
  let next = text;
  for (const [field] of removals) {
    next = unpatch(next, field);
  }

  for (const [field, value] of writes) {
    next = put(next, keys(field), value);
  }

  return next;
}

/** Adds the leaves of `value`, found at `pointer`, to `fields`. */
function leaves(value: unknown, pointer: string, fields: Map<BrushDocumentField, unknown>) {
  if (isObject(value) && Object.keys(value).length) {
    for (const [key, item] of Object.entries(value)) {
      leaves(item, pointer + '/' + escape(key), fields);
    }
  } else if (pointer) {
    fields.set(pointer as BrushDocumentField, value);
  }
}

/** Adds the fields `after` changes from `before`, both found at `pointer`, to `changes`; see `documentChanges`. */
function diff(before: unknown, after: unknown, pointer: string, changes: Map<BrushDocumentField, unknown>) {
  if (isObject(before) && isObject(after) && Object.keys(before).length && Object.keys(after).length) {
    for (const [key, item] of Object.entries(after)) {
      const child = pointer + '/' + escape(key);
      if (Object.hasOwn(before, key)) {
        diff(before[key], item, child, changes);
      } else {
        leaves(item, child, changes);
      }
    }

    for (const key of Object.keys(before)) {
      if (!Object.hasOwn(after, key)) {
        changes.set((pointer + '/' + escape(key)) as BrushDocumentField, removed);
      }
    }
  } else if (!same(before, after)) {
    // Another kind of value, or another leaf: `after`'s leaves replace what `before` held there.
    if (isObject(after) && Object.keys(after).length) {
      leaves(after, pointer, changes);
    } else if (pointer) {
      changes.set(pointer as BrushDocumentField, after);
    }
  }
}

/** Whether two field values are the same JSON. */
function same(a: unknown, b: unknown) {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** `text` with `value` at `path`, creating the objects on the way that it lacks. */
function put(text: string, path: readonly string[], value: unknown) {
  let node = JSON.parse(text) as Record<string, unknown>;
  for (const [index, key] of path.entries()) {
    if (index === path.length - 1 || !Object.hasOwn(node, key) || !isObject(node[key])) {
      // `node` is an object: the walk only goes into objects, starting at the document's root.
      const nested = path.slice(index + 1).reduceRight<unknown>((child, name) => ({ [name]: child }), value);
      return patch(text, pointerOf(path.slice(0, index + 1)), nested);
    }

    node = node[key] as Record<string, unknown>;
  }

  return text;
}

function keys(field: BrushDocumentField) {
  return field
    .slice(1)
    .split('/')
    .map((key) => key.replace(/~1/g, '/').replace(/~0/g, '~'));
}

function depth(field: BrushDocumentField) {
  return field.split('/').length;
}

function pointerOf(path: readonly string[]) {
  return '/' + path.map(escape).join('/');
}

/** A JSON Pointer token for `key`. */
function escape(key: string) {
  return key.replace(/~/g, '~0').replace(/\//g, '~1');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

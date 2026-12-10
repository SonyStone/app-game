import { patch } from '@app-game/paint-core/paintbrush/document';

/**
 * A field of a brush document, addressed by its JSON Pointer: every leaf of the document's JSON, that is a value that
 * is neither an object nor an array, an array as a whole, or an empty object. The Photoshop groups, the dual brush, the
 * texture and the dynamics of a document are fields like this, so two edits of different groups write different
 * fields.
 */
export type BrushDocumentField = `/${string}`;

/** Marks a field to remove in {@link putDocumentFields}. */
export const removed: unique symbol = Symbol('removed');

/** The fields of the document `text` with their values. Throws when `text` is not JSON. */
export function documentFields(text: string): Map<BrushDocumentField, unknown> {
  const fields = new Map<BrushDocumentField, unknown>();
  visit(JSON.parse(text) as unknown, '');
  return fields;

  function visit(value: unknown, pointer: string) {
    if (isObject(value) && Object.keys(value).length) {
      for (const [key, item] of Object.entries(value)) {
        visit(item, pointer + '/' + escape(key));
      }
    } else if (pointer) {
      fields.set(pointer as BrushDocumentField, value);
    }
  }
}

/**
 * The fields whose values differ between the documents `before` and `after`, with their values in `after`:
 * {@link removed} for those `after` lacks. Every field of `after` without `before`. Throws when either text is not JSON.
 */
export function documentChanges(before: string | undefined, after: string): Map<BrushDocumentField, unknown> {
  const next = documentFields(after);
  if (before === undefined) {
    return next;
  }

  const previous = documentFields(before);
  const changes = new Map<BrushDocumentField, unknown>();
  for (const [field, value] of next) {
    if (!previous.has(field) || !same(previous.get(field), value)) {
      changes.set(field, value);
    }
  }

  for (const field of previous.keys()) {
    if (!next.has(field)) {
      changes.set(field, removed);
    }
  }

  return changes;
}

/**
 * The document `text` with each field of `fields` set to its value or, for {@link removed}, taken out. A field whose
 * parent the document lacks, or holds as another kind of value, gets the objects on the way. Untouched parts of the
 * text keep their spelling. Throws when `text` is not JSON or a value cannot be written as JSON.
 */
export function putDocumentFields(text: string, fields: ReadonlyMap<BrushDocumentField, unknown>): string {
  const entries = [...fields];
  // Removals first, deepest first, so a removed leaf never takes away a parent a later write creates.
  const removals = entries.filter(([, value]) => value === removed).sort(([a], [b]) => depth(b) - depth(a));
  const writes = entries.filter(([, value]) => value !== removed).sort(([a], [b]) => depth(a) - depth(b));
  let next = text;
  for (const [field] of removals) {
    next = remove(next, keys(field));
  }

  for (const [field, value] of writes) {
    next = put(next, keys(field), value);
  }

  return next;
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

/** `text` without the field at `path`; the text itself when it has none. */
function remove(text: string, path: readonly string[]) {
  const parentPath = path.slice(0, -1);
  let parent: unknown = JSON.parse(text);
  for (const key of parentPath) {
    if (!isObject(parent) || !Object.hasOwn(parent, key)) {
      return text;
    }

    parent = parent[key];
  }

  const key = path[path.length - 1]!;
  if (!isObject(parent) || !Object.hasOwn(parent, key)) {
    return text;
  }

  const rest = { ...parent };
  delete rest[key];
  return parentPath.length ? patch(text, pointerOf(parentPath), rest) : JSON.stringify(rest);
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

import { describe, expect, it } from 'vitest';
import { documentChanges, putDocumentFields, removed } from './brushDocumentFields';

describe('brush document fields', () => {
  const before =
    '{"id":9007199254740993,"definition":{"tip":{"size":10},"dual":{"tip":{"size":4},"mode":"multiply"},"flow":1}}';

  it('takes out an object a document lost as one field, and puts it back leaf by leaf', () => {
    const after = '{"id":9007199254740993,"definition":{"tip":{"size":10},"flow":1}}';
    const changes = documentChanges(before, after);
    expect([...changes]).toEqual([['/definition/dual', removed]]);
    expect(putDocumentFields(before, changes)).toBe(after);
    expect([...documentChanges(after, before).keys()]).toEqual(['/definition/dual/tip/size', '/definition/dual/mode']);
  });

  it('keeps the text of untouched members, numbers beyond double precision included', () => {
    const changes = new Map<`/${string}`, unknown>([
      ['/definition/flow', removed],
      ['/definition/dual/mode', removed],
      ['/definition/tip/size', 12]
    ]);
    expect(putDocumentFields(before, changes)).toBe(
      '{"id":9007199254740993,"definition":{"tip":{"size":12},"dual":{"tip":{"size":4}}}}'
    );
  });

  it('replaces a leaf by an object and an object by a leaf', () => {
    const after =
      '{"id":9007199254740993,"definition":{"tip":4,"dual":{"tip":{"size":4},"mode":"multiply"},"flow":{"a":1}}}';
    const changes = documentChanges(before, after);
    expect([...changes]).toEqual([
      ['/definition/tip', 4],
      ['/definition/flow/a', 1]
    ]);
    expect(JSON.parse(putDocumentFields(before, changes))).toEqual(JSON.parse(after));
  });
});

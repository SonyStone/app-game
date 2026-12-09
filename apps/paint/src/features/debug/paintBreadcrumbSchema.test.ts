import { expect, it } from 'vitest';
import { paintBreadcrumbKinds, paintBreadcrumbLimits, readPaintBreadcrumb } from './paintBreadcrumbSchema';

it('accepts every kind and keeps only known, valid fields', () => {
  for (const kind of paintBreadcrumbKinds) {
    expect(readPaintBreadcrumb({ seq: 1, t: 2.5, kind, extra: 1 })).toMatchObject({ seq: 1, t: 2.5, kind });
  }

  expect(readPaintBreadcrumb({
    seq: 3, t: 1, kind: 'phase', requestId: 'r1', opId: 4, generation: 2, frame: 9, phase: 'settle', detail: 'ok', extra: 1
  })).toEqual({ seq: 3, t: 1, kind: 'phase', requestId: 'r1', opId: 4, generation: 2, frame: 9, phase: 'settle', detail: 'ok' });
});

it('rejects a malformed event and omits an invalid optional field', () => {
  expect(readPaintBreadcrumb(undefined)).toBeUndefined();
  expect(readPaintBreadcrumb({ seq: 1.5, t: 1, kind: 'frame' })).toBeUndefined();
  expect(readPaintBreadcrumb({ seq: 1, t: Number.NaN, kind: 'frame' })).toBeUndefined();
  expect(readPaintBreadcrumb({ seq: 1, t: 1, kind: 'other' })).toBeUndefined();

  const read = readPaintBreadcrumb({
    seq: 1, t: 1, kind: 'phase', requestId: 'a\nb', phase: 'x'.repeat(paintBreadcrumbLimits.phase + 1),
    detail: 'y'.repeat(paintBreadcrumbLimits.detail), opId: -1, frame: 1.5
  });
  expect(read).toMatchObject({ detail: 'y'.repeat(paintBreadcrumbLimits.detail) });
  expect(Object.keys(read!).sort()).toEqual(['detail', 'kind', 'seq', 't']);
});

/**
 * The breadcrumb shape shared by the editor, the dev server router and the Playwright blackbox. Keep this module free
 * of Solid and DOM imports so Node-side consumers can load it.
 */

/** The kinds of editor activity a breadcrumb can report. */
export const paintBreadcrumbKinds = ['request', 'reply', 'receipt', 'milestone', 'frame', 'phase', 'error'] as const;

/** Longest accepted text fields, in characters; longer values are dropped by {@link readPaintBreadcrumb}. */
export const paintBreadcrumbLimits = { requestId: 200, phase: 100, detail: 512 } as const;

/** Lightweight editor activity shared with the DevTools bridge and Playwright. */
export type PaintBreadcrumb = {
  seq: number;
  t: number;
  kind: (typeof paintBreadcrumbKinds)[number];
  requestId?: string;
  opId?: number;
  generation?: number;
  milestone?: string;
  phase?: string;
  frame?: number;
  detail?: string;
};

/**
 * Validates one breadcrumb received from a page. Returns a copy that holds only the known fields, or `undefined` when
 * the sequence number, time or kind is not valid. An invalid optional field is omitted, as a missing one is, rather than
 * rejecting the event.
 */
export function readPaintBreadcrumb(value: unknown): PaintBreadcrumb | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }

  const { seq, t, kind, requestId, opId, generation, milestone, phase, frame, detail } = value as Record<string, unknown>;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || typeof t !== 'number' || !Number.isFinite(t)) {
    return undefined;
  }

  if (!(paintBreadcrumbKinds as readonly unknown[]).includes(kind)) {
    return undefined;
  }

  const optional = {
    requestId: readId(requestId, paintBreadcrumbLimits.requestId),
    opId: readCounter(opId),
    generation: readCounter(generation),
    milestone: readText(milestone, paintBreadcrumbLimits.phase),
    phase: readText(phase, paintBreadcrumbLimits.phase),
    frame: readCounter(frame),
    detail: readText(detail, paintBreadcrumbLimits.detail)
  };
  return {
    seq,
    t,
    kind: kind as PaintBreadcrumb['kind'],
    ...Object.fromEntries(Object.entries(optional).filter(([, field]) => field !== undefined))
  };
}

function readId(value: unknown, max: number) {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || /[\u0000-\u001f]/.test(value)) {
    return undefined;
  }

  return value;
}

function readText(value: unknown, max: number) {
  return typeof value === 'string' && value.length <= max ? value : undefined;
}

function readCounter(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { readBoundedFile } from './artifacts.mjs';
import { maxArtifactBytes } from './limits.mjs';

const recordingId = z.string().regex(/^(?:fixture:)?[A-Za-z0-9_-]+$/)
  .describe('Directory ID from paint_pen_library, including the fixture: prefix when present.');

/** Without an ID, discovery only needs the recording directory names. */
export const librarySchema = z.strictObject({ recordingId: recordingId.optional() });

/** Identifies one complete contact, without passing a multi-megabyte event array through the model. */
export const penSource = z.strictObject({
  recordingId: recordingId.optional(),
  path: z.string().min(1).optional().describe('Local recording.json, including the path returned by paint_pen_generate.'),
  index: z.number().int().positive().default(1).describe('One-based pen stroke index, default 1.')
}).refine(({ recordingId, path }) => !!recordingId !== !!path, 'Provide either recordingId or path.');

/** Paths are transformed in CSS pixels before optional centering in the destination editor. */
export const generateSchema = z.strictObject({
  source: penSource,
  outputDir: z.string().min(1).optional().describe('Parent for a new private recording directory. Defaults to the OS temporary directory.'),
  shape: z.enum(['recorded', 'line', 'circle', 'spiral', 'hatch', 'zigzag']).default('recorded'),
  size: z.number().positive().max(16384).optional().describe('Span in CSS px before rotation. Defaults to original span or 300 for a new shape.'),
  speed: z.number().min(0.05).max(20).default(1).describe('Playback multiplier for every timestamp, including coalesced samples.'),
  rotation: z.number().min(-360).max(360).default(0).describe('Clockwise path rotation in degrees.'),
  bend: z.number().min(-4096).max(4096).default(0).describe('Peak vertical displacement in CSS px along the path.'),
  pressure: z.number().min(0).max(10).default(1).describe('Multiply the pressure curve, saturating at full pressure.'),
  tilt: z.number().min(0).max(5).default(1).describe('Scale pen inclination from vertical, preserving azimuth.'),
  turns: z.number().int().min(1).max(32).default(3).describe('Spiral turns or pairs of hatch/zigzag legs.')
});

/** Lists local takes without reading their contents, or summarizes one take without exposing its drawing or notes. */
export async function penLibrary({ recordingId }) {
  if (!recordingId) {
    const recordings = [];
    for (const [prefix, directory] of Object.entries(roots)) {
      const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
        if (error.code !== 'ENOENT') {
          throw error;
        }
        return [];
      });
      for (const entry of entries) {
        if (entry.isDirectory() && /^[A-Za-z0-9_-]+$/.test(entry.name)) {
          recordings.push(prefix + entry.name);
        }
      }
    }
    return { recordings: recordings.sort() };
  }

  const { strokes, environment } = await readTake({ recordingId });
  return {
    recordingId, viewport: environment.viewport, devicePixelRatio: environment.devicePixelRatio,
    strokes: strokes.map((events, i) => ({ index: i + 1, ...summarizeStroke(events) }))
  };
}

/** Saves just the selected pen events as portable Paint input in a fresh directory. */
export async function generatePen(args) {
  const { events, environment } = await loadPen(args.source);
  const generated = transformPen(events, args);
  const summary = summarizeStroke(generated);
  const id = 'pen-' + summary.inputHash;
  const bytes = Buffer.from(JSON.stringify({
    version: 1, id, startedAt: new Date(0).toISOString(), duration: summary.durationMs, note: '',
    environment, initial: {}, files: {}, events: generated
  }));
  if (bytes.length > maxArtifactBytes) {
    throw new Error('Generated pen input exceeds the artifact budget.');
  }

  const parent = resolve(args.outputDir ?? tmpdir());
  await mkdir(parent, { recursive: true });
  const path = join(await mkdtemp(join(parent, 'paint-pen-')), 'recording.json');
  await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
  return { source: { path }, ...summary };
}

/** Loads just one stroke, with time zero at tip-down and original viewport coordinates. */
export async function loadPen(source) {
  const { strokes, environment } = await readTake(source);
  const events = strokes[source.index - 1];
  if (!events) {
    throw new Error(`No pen stroke ${source.index}. Found ${strokes.length} complete canvas strokes.`);
  }

  return { events, environment };
}

const roots = {
  '': fileURLToPath(new URL('../../recordings/', import.meta.url)),
  'fixture:': fileURLToPath(new URL('../../tests/fixtures/recordings/', import.meta.url))
};

async function readTake({ recordingId, path }) {
  if (!path) {
    const prefix = recordingId.startsWith('fixture:') ? 'fixture:' : '';
    path = join(roots[prefix], recordingId.slice(prefix.length), 'recording.json');
  }

  const take = JSON.parse((await readBoundedFile(path)).toString('utf8'));
  if (take?.version !== 1 || !Array.isArray(take.events)) {
    throw new Error('Expected Paint recording.json version 1.');
  }
  const environment = environmentSchema.parse(take.environment);
  return { strokes: extractStrokes(take.events), environment };
}

const environmentSchema = z.object({
  userAgent: z.string(), viewport: z.object({ width: z.number().positive(), height: z.number().positive() }),
  devicePixelRatio: z.number().positive(), maxTouchPoints: z.number(), rawPointerUpdates: z.boolean()
});

/** Isolate complete tip contacts. UI gestures, touches, unrelated pointers and canceled or partial contacts are excluded. */
export function extractStrokes(events) {
  const pending = new Map();
  const strokes = [];
  for (const event of events) {
    if (event?.kind !== 'pointer' || event.pointerType !== 'pen') {
      continue;
    }

    const id = event.pointerId;
    if (event.type === 'pointerdown') {
      pending.delete(id);
      if (event.button === 0 && (!event.target || /^canvas\b/.test(event.target))) {
        pending.set(id, []);
      }
    }
    const stroke = pending.get(id);
    if (!stroke) {
      continue;
    }
    if (event.type === 'pointercancel') {
      pending.delete(id);
      continue;
    }

    stroke.push(event);
    if (event.type === 'pointerup') {
      pending.delete(id);
      const start = stroke[0].time;
      const pointers = stroke.map(pointer => pointerSchema.parse(pointer));
      strokes.push(mapSamples(pointers, p => ({ ...p, time: p.time - start })));
    }
  }
  return strokes;
}

const sample = z.object({
  time: z.number(), clientX: z.number(), clientY: z.number(), pressure: z.number().min(0).max(1),
  buttons: z.number().int(), tiltX: z.number(), tiltY: z.number(), twist: z.number(),
  altitudeAngle: z.number(), azimuthAngle: z.number(), tangentialPressure: z.number(), width: z.number(), height: z.number()
});

// Strip DOM targets and keyboard modifiers. A pen workload must not activate a UI control or an alternate tool.
const pointerSchema = sample.extend({
  kind: z.literal('pointer'),
  type: z.enum(['pointerdown', 'pointermove', 'pointerrawupdate', 'pointerup', 'gotpointercapture', 'lostpointercapture']),
  pointerId: z.number().int(), pointerType: z.literal('pen'), isPrimary: z.boolean(), button: z.number().int(),
  coalesced: z.array(sample).optional()
});

/** Counts raw dispatches and batched samples separately. The hash covers exact input, independent of the live brush. */
export function summarizeStroke(events) {
  let rawUpdates = 0;
  let coalescedSamples = 0;
  let peakPressure = 0;
  let maxTiltDegrees = 0;
  for (const event of events) {
    rawUpdates += Number(event.type === 'pointerrawupdate');
    coalescedSamples += event.coalesced?.length ?? 0;
    for (const p of [event, ...(event.coalesced ?? [])]) {
      peakPressure = Math.max(peakPressure, p.pressure);
      maxTiltDegrees = Math.max(maxTiltDegrees, 90 - p.altitudeAngle * 180 / Math.PI);
    }
  }
  return {
    events: events.length, rawUpdates, coalescedSamples, peakPressure, maxTiltDegrees,
    durationMs: events.at(-1).time,
    inputHash: createHash('sha256').update(JSON.stringify(events)).digest('hex')
  };
}

/** Remap distance traveled, keeping the pen's uneven cadence, local jitter and measured axes at each original sample. */
export function transformPen(events, { shape, size, speed, rotation, bend, pressure, tilt, turns }) {
  const points = events.flatMap(e => [e, ...(e.coalesced ?? [])]);
  const { x, y, span } = bounds(points);
  const scale = size === undefined || !span ? 1 : size / span;
  const angle = rotation * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const progress = shape === 'recorded' && !bend ? undefined : measurePath(points);

  return mapSamples(events, p => {
    let dx = p.clientX - x;
    let dy = p.clientY - y;
    if (shape === 'recorded') {
      dx *= scale;
      dy *= scale;
    } else {
      const { fraction, jitterX, jitterY } = progress.get(p.time);
      const [u, v] = pathPoint(shape, fraction, turns);
      dx = u * (size ?? 300) + jitterX;
      dy = v * (size ?? 300) + jitterY;
    }
    if (bend) {
      dy += bend * Math.sin(Math.PI * progress.get(p.time).fraction);
    }

    const point = {
      ...p, clientX: x + dx * cos - dy * sin, clientY: y + dx * sin + dy * cos,
      time: p.time / speed, pressure: Math.min(1, p.pressure * pressure)
    };
    if (tilt !== 1) {
      point.altitudeAngle = Math.max(0, Math.PI / 2 - (Math.PI / 2 - p.altitudeAngle) * tilt);
      const slope = Math.tan(Math.PI / 2 - point.altitudeAngle);
      point.tiltX = Math.round(Math.atan(Math.cos(p.azimuthAngle) * slope) * 180 / Math.PI);
      point.tiltY = Math.round(Math.atan(Math.sin(p.azimuthAngle) * slope) * 180 / Math.PI);
    }
    return point;
  });
}

function mapSamples(events, transform) {
  return events.map(event => {
    const point = transform(event);
    if (event.coalesced) {
      point.coalesced = event.coalesced.map(transform);
    }
    return point;
  });
}

function bounds(points) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const p of points) {
    left = Math.min(left, p.clientX);
    right = Math.max(right, p.clientX);
    top = Math.min(top, p.clientY);
    bottom = Math.max(bottom, p.clientY);
  }
  return { x: (left + right) / 2, y: (top + bottom) / 2, span: Math.max(right - left, bottom - top) };
}

// Raw and move packets often carry the same observations. A repeated timestamp must map to the same position.
function measurePath(points) {
  const ordered = [...new Map(points.map(p => [p.time, p])).values()].sort((a, b) => a.time - b.time);
  let distance = 0;
  const samples = new Map();
  for (const [i, p] of ordered.entries()) {
    const prev = ordered[i - 1] ?? p;
    const next = ordered[i + 1] ?? p;
    distance += Math.hypot(p.clientX - prev.clientX, p.clientY - prev.clientY);
    const dt = next.time - prev.time;
    const t = dt ? (p.time - prev.time) / dt : 0;
    const dx = p.clientX - (prev.clientX + (next.clientX - prev.clientX) * t);
    const dy = p.clientY - (prev.clientY + (next.clientY - prev.clientY) * t);
    const limit = Math.max(1, Math.hypot(dx, dy));
    samples.set(p.time, { fraction: distance, jitterX: dx / limit, jitterY: dy / limit });
  }
  if (!distance) {
    throw new Error('Choose a moving pen stroke to generate a path.');
  }
  for (const sample of samples.values()) {
    sample.fraction /= distance;
  }
  return samples;
}

function pathPoint(shape, t, turns) {
  switch (shape) {
    case 'line':
      return [t - 0.5, 0];
    case 'circle':
      return [Math.cos(2 * Math.PI * t) / 2, Math.sin(2 * Math.PI * t) / 2];
    case 'spiral': {
      const r = Math.sqrt(t);
      return [r * Math.cos(turns * 2 * Math.PI * r) / 2, r * Math.sin(turns * 2 * Math.PI * r) / 2];
    }
    case 'hatch':
      return [Math.cos(turns * 2 * Math.PI * t) / 2, t - 0.5];
    case 'zigzag':
      return [t - 0.5, Math.abs(2 * ((turns * t) % 1) - 1) - 0.5];
  }
}

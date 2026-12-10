import { z } from 'zod';
import { toBase64 } from '../storage';

const count = z.number().int().nonnegative();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const time = { atUs: count };
const identity = { seq: count.positive() };
const entry = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('input'), ...identity, ...time, message: z.json(),
    // A dispatched contact may be refused or ignored before a plan is compiled. Coalesced inputs have no field.
    stroke: z.object({ seed: count.max(0xffff_ffff), brushLod: count, execution: z.json() }).nullable().optional() }),
  z.object({ kind: z.literal('dispatch'), ...identity, ...time }),
  z.object({ kind: z.literal('complete'), ...identity, ...time }),
  z.object({ kind: z.literal('stroke-idle'), timer: count.positive(), ...time })
]);

/** Separately versioned engine semantics. Bump when a tape needs a different runtime to replay faithfully. */
export const intentEngineVersion = 2;

/** Maximum encoded tape size. Leaves room for the DevTools transport envelope. */
export const maxIntentTapeBytes = 64 * 1024 * 1024;

const tapeSchema = z.object({
  header: z.object({
    schema: z.literal('paint-intents'),
    version: z.literal(1),
    engine: z.literal([1, intentEngineVersion]),
    baseline: digest,
    restored: z.boolean(),
    ingress: z.object({ generation: count.positive(), seq: count.positive(), lastOpId: count.optional() }),
    revisions: z.object({ document: count, layer: count }).optional(),
    view: z.object({
      camera: z.object({
        x: z.number(), y: z.number(), zoom: z.number().positive(), angle: z.number(), mirrored: z.boolean()
      }),
      size: z.object({ width: z.number().nonnegative(), height: z.number().nonnegative() }),
      dpr: z.number().positive()
    }),
    /** Optional scenario label, or zero. Each contact plan carries the actual stroke seed. */
    seed: count.max(0xffff_ffff),
    endUs: count,
    /** Allocations are ordered across document, import and feature edit code. */
    ids: z.array(z.string().uuid()),
    idleElapsedMs: z.array(z.number().nonnegative()),
    progress: z.array(z.boolean()).optional(),
    /** New engine-2 captures finish the active stroke at a feature edit. */
    featureInterruptsStroke: z.literal(true).optional(),
    deviceLimits: z.object({ maxTextureDimension2D: count, maxTextureArrayLayers: count }).optional(),
    controls: z.json().optional(),
    tools: z.json(),
    history: z.json(),
    historySource: z.json(),
    resources: z.record(digest, z.object({ byteLength: count, data: z.string() }))
  }),
  body: z.array(entry)
});

/**
 * Portable engine input tape. It includes a baseline .paint drawing, imported files, brush resources, clipboard, and tool
 * state. Existing undo/redo history and its selected source are included only by explicit request. Commands after
 * the baseline can contain pixels or other private data. Dispatch and completion share the ingress timeline.
 */
export type PaintIntentTape = z.infer<typeof tapeSchema>;
/** An admitted command, queue fence, or stroke idle timer at its recorded time. */
export type IntentEntry = PaintIntentTape['body'][number];
type ResourceManifest = PaintIntentTape['header']['resources'];
type EncodedValue = z.infer<ReturnType<typeof z.json>>;

/** Validates versions, ordering, and the handshake boundary before a tape can reach the engine. */
export function parseIntentTape(value: unknown): PaintIntentTape {
  const tape = tapeSchema.parse(value);
  const { engine, revisions } = tape.header;
  if (engine === intentEngineVersion && (!revisions || revisions.layer > revisions.document)) {
    throw new Error('Paint intent tape has invalid baseline revisions.');
  }
  const inputs = new Set<number>();
  let seq = tape.header.ingress.seq;
  let atUs = 0;
  let running: number | undefined;
  let lastDispatch = seq;
  let lastIdle = 0;
  for (const item of tape.body) {
    if (item.atUs < atUs) {
      throw new Error('Paint intent times must be monotonic.');
    }

    atUs = item.atUs;
    switch (item.kind) {
      case 'input':
        if (item.seq <= seq) {
          throw new Error('Paint intent input sequences must increase.');
        }
        seq = item.seq;
        inputs.add(seq);
        break;
      case 'dispatch':
        if (running !== undefined || !inputs.has(item.seq) || item.seq <= lastDispatch) {
          throw new Error('Invalid Paint intent dispatch fence.');
        }
        running = lastDispatch = item.seq;
        break;
      case 'complete':
        if (running !== item.seq) {
          throw new Error('Invalid Paint intent completion fence.');
        }
        running = undefined;
        break;
      case 'stroke-idle':
        if (item.timer <= lastIdle) {
          throw new Error('Paint stroke idle timers must fire in scheduling order.');
        }
        lastIdle = item.timer;
        break;
    }
  }

  if (running !== undefined) {
    throw new Error('The Paint intent tape ends during a dispatch.');
  }
  if (tape.header.endUs < atUs) {
    throw new Error('The Paint intent checkpoint precedes its last input.');
  }

  return tape;
}

/** Encodes structured ingress data and deduplicates binary payloads by SHA-256. */
export function createIntentEncoder() {
  const resources: ResourceManifest = {};

  return { encode, binary, manifest: () => ({ ...resources }) };

  async function binary(bytes: Uint8Array<ArrayBuffer>) {
    const sha = await sha256(bytes);
    resources[sha] ??= { byteLength: bytes.byteLength, data: toBase64(bytes) };
    return sha;
  }

  async function encode(value: unknown): Promise<EncodedValue> {
    if (value === null || typeof value === 'boolean' || typeof value === 'string') {
      return value;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
    if (value === undefined) {
      return { $paint: 'undefined' };
    }
    if (value instanceof Blob) {
      return { $paint: 'blob', digest: await binary(new Uint8Array(await value.arrayBuffer())), type: value.type };
    }
    if (value instanceof Uint8Array || value instanceof Uint8ClampedArray ||
        value instanceof Float32Array || value instanceof ArrayBuffer) {
      const bytes = value instanceof ArrayBuffer
        ? new Uint8Array(value)
        : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      const type = value instanceof Uint8Array ? 'u8' : value instanceof Uint8ClampedArray ? 'clamped'
        : value instanceof Float32Array ? 'f32' : 'buffer';
      return { $paint: type, digest: await binary(bytes.slice()) };
    }
    if (value instanceof Map) {
      return { $paint: 'map', entries: await Promise.all([...value].map(encode)) };
    }
    if (Array.isArray(value)) {
      return Promise.all(value.map(encode));
    }
    if (value && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
      const entries = await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await encode(item)] as const));
      return Object.hasOwn(value, '$paint') ? { $paint: 'object', entries: entries.map(([key, item]) => [key, item]) }
        : Object.fromEntries(entries);
    }

    throw new Error('A Paint intent contains a value that cannot be replayed.');
  }
}

/** Verifies content on first use. Every consumer receives its own copy of mutable bytes. */
export function createIntentDecoder(resources: ResourceManifest) {
  const loaded = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
  return { decode, binary };

  async function binary(sha: string) {
    let pending = loaded.get(sha);
    if (!pending) {
      pending = readResource(sha);
      loaded.set(sha, pending);
    }

    return (await pending).slice();
  }

  async function readResource(sha: string) {
    const resource = Object.hasOwn(resources, sha) ? resources[sha] : undefined;
    if (!resource) {
      throw new Error(`Missing Paint intent resource ${sha}.`);
    }

    const bytes = Uint8Array.from(atob(resource.data), (char) => char.charCodeAt(0));
    if (bytes.byteLength !== resource.byteLength || await sha256(bytes) !== sha) {
      throw new Error(`Corrupt Paint intent resource ${sha}.`);
    }

    return bytes;
  }

  async function decode(value: EncodedValue): Promise<unknown> {
    if (Array.isArray(value)) {
      return Promise.all(value.map(decode));
    }
    if (typeof value !== 'object' || value === null) {
      return value;
    }
    if (!Object.hasOwn(value, '$paint')) {
      return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await decode(item)])));
    }
    if (value.$paint === 'undefined') {
      return undefined;
    }
    if (value.$paint === 'map' || value.$paint === 'object') {
      if (!Array.isArray(value.entries) || value.entries.some((pair) => !Array.isArray(pair) || pair.length !== 2)) {
        throw new Error('Invalid Paint intent entries.');
      }

      const entries = await Promise.all(value.entries.map(async (pair) => {
        const [key, item] = pair as [EncodedValue, EncodedValue];
        return [await decode(key), await decode(item)] as const;
      }));
      return value.$paint === 'map' ? new Map(entries) : Object.fromEntries(entries);
    }
    if (typeof value.digest !== 'string') {
      throw new Error('Invalid Paint intent resource reference.');
    }

    const bytes = await binary(value.digest);
    switch (value.$paint) {
      case 'blob':
        if (typeof value.type === 'string') {
          return new Blob([bytes], { type: value.type });
        }
        break;
      case 'u8': return bytes;
      case 'clamped': return new Uint8ClampedArray(bytes.buffer);
      case 'f32': return new Float32Array(bytes.buffer);
      case 'buffer': return bytes.buffer;
    }

    throw new Error('Invalid Paint intent resource type.');
  }
}

async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

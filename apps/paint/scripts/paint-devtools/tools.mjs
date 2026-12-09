import { z } from 'zod';
import {
  encodedPixelBytes,
  maxEditorTimeoutMs,
  maxPayloadBytes,
  pixelFrameOverheadBytes,
  pixelRectFits,
  toolGraceMs
} from './limits.mjs';

/**
 * @typedef {(method: string, args?: unknown[], timeoutMs?: number) => Promise<unknown>} ToolInvoke
 * @typedef {{
 *   name: string,
 *   description: string,
 *   inputSchema: Record<string, unknown>,
 *   schema: import('zod').ZodType,
 *   timeoutMs: (args: Record<string, unknown>) => number,
 *   run: (args: Record<string, unknown>, invoke: ToolInvoke) => Promise<unknown>
 * }} DevtoolsTool
 */

/** Operator outcome that the editor completed without doing the work. Preserved on `isError` results. */
export class DevtoolsOperatorError extends Error {
  /**
   * @param {Record<string, unknown>} outcome
   */
  constructor(outcome) {
    const message = typeof outcome.message === 'string' ? outcome.message : String(outcome.status ?? 'failed');
    super(message);
    this.name = 'DevtoolsOperatorError';
    this.outcome = outcome;
  }
}

const defaultTimeoutMs = 30_000;

const rect = z.strictObject({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number()
}).describe('Pixel rectangle. Omit it to read the whole presented frame or the layer bounds the editor uses.');

const stroke = z.strictObject({
  points: z.array(z.strictObject({
    x: z.number(),
    y: z.number(),
    pressure: z.number().min(0).max(1),
    tiltX: z.number().optional(),
    tiltY: z.number().optional(),
    time: z.number()
  })).min(1),
  pointerType: z.enum(['pen', 'mouse', 'touch']).optional(),
  coordinates: z.enum(['canvas', 'viewport']).optional()
}).describe('Pointer samples in CSS pixels. Time is the event timestamp in milliseconds, in nondecreasing order.');

/** MCP tools that forward to `window.__paintDebug`. */
export const devtoolsTools = [
  tool(
    'paint_state',
    'Returns the live editor snapshot: layers, tool, brush, camera, save state, and queue.',
    z.strictObject({}),
    (_args, invoke) => invoke('getState')
  ),
  tool(
    'paint_list_operators',
    'Lists registered operators and whether each one is currently enabled.',
    z.strictObject({}),
    (_args, invoke) => invoke('listOperators')
  ),
  tool(
    'paint_dispatch',
    'Runs an operator by id. Pass params when that operator takes an argument object.',
    z.strictObject({
      id: z.string().min(1).describe('Operator id, for example "history.undo" or "tool.choose".'),
      params: z.unknown().optional().describe('Argument object for the operator. Omit it when the operator takes none.')
    }),
    async (args, invoke) => {
      const outcome = await invoke('dispatch', args.params === undefined ? [args.id] : [args.id, args.params]);

      if (failedOperator(outcome)) {
        throw new DevtoolsOperatorError(/** @type {Record<string, unknown>} */ (outcome));
      }

      return outcome;
    }
  ),
  tool(
    'paint_wait_settled',
    'Waits until rendering and, by default, the IndexedDB checkpoint have caught up. Returns the editor snapshot.',
    z.strictObject({
      persisted: z.boolean().optional().describe('When true, the checkpoint must finish. Defaults to true.'),
      timeoutMs: z.number().positive().finite().max(maxEditorTimeoutMs).optional()
        .describe(`How long the editor may take, in milliseconds. Defaults to 30000. The maximum is ${maxEditorTimeoutMs}, so the bridge timeout and both grace periods stay inside the shared cap.`)
    }),
    (args, invoke) => {
      const options = {};
      const editorTimeout = editorTimeoutMs(args.timeoutMs);

      if (args.persisted !== undefined) {
        options.persisted = args.persisted;
      }

      if (args.timeoutMs !== undefined) {
        options.timeoutMs = editorTimeout;
      }

      return invoke('waitSettled', Object.keys(options).length ? [options] : [], editorTimeout + toolGraceMs);
    }
  ),
  tool(
    'paint_document_hash',
    'Hashes committed pixels and ordered layer metadata. Compare it before and after a stroke or undo.',
    z.strictObject({}),
    (_args, invoke) => invoke('getDocumentHash')
  ),
  tool(
    'paint_read_pixels',
    'Reads pixels from the presented canvas, including paper, or from one layer in document coordinates.',
    readPixelsSchema(),
    async (args, invoke) => {
      assertPixelRect(args);

      if (args.source === 'presented') {
        if (args.rect === undefined) {
          const state = await invoke('getState');
          const frame = presentedFrame(state);

          if (!frame) {
            throw new Error('paint_state did not report the presented frame size, so the whole frame was not read.');
          }

          assertPixelBudget(frame.width, frame.height, 4, 'presented frame');
        }

        return invoke('readPresentedPixels', args.rect === undefined ? [] : [args.rect]);
      }

      const options = args.target === undefined ? undefined : { target: args.target };
      const callArgs = [args.layerId];

      if (args.rect !== undefined || options !== undefined) {
        callArgs.push(args.rect);
      }

      if (options !== undefined) {
        callArgs.push(options);
      }

      return invoke('readLayerPixels', callArgs);
    }
  ),
  tool(
    'paint_synth_stroke',
    'Dispatches a pointer stroke on the drawing canvas. Points are canvas CSS pixels unless coordinates is "viewport".',
    z.strictObject({
      stroke: stroke.describe('Stroke to synthesize. Defaults to a pen in canvas coordinates.')
    }),
    (args, invoke) => invoke('synthStroke', [args.stroke])
  ),
  tool(
    'paint_inspect_pixel',
    'Explains the committed document pixel at integer coordinates x and y, including each layer and the composited color.',
    z.strictObject({
      x: z.number().int().describe('Document x, in pixels.'),
      y: z.number().int().describe('Document y, in pixels.')
    }),
    (args, invoke) => invoke('inspectPixel', [{ x: args.x, y: args.y }])
  ),
  tool(
    'paint_trace',
    'Returns recent commands, events, operator dispatches, and errors. Set clear to drop them first.',
    z.strictObject({
      clear: z.boolean().optional().describe('When true, clears the trace and then returns the empty log.')
    }),
    async (args, invoke) => {
      if (args.clear === true) {
        await invoke('clearTrace');
      }

      return invoke('getTrace');
    }
  ),
  tool(
    'paint_replay',
    'Replays an input recording on the current document and returns how many engine commands it posted.',
    z.strictObject({
      recording: z.looseObject({
        version: z.literal(1),
        id: z.string().min(1),
        events: z.array(z.unknown())
      }).describe('Version 1 input recording. Extra fields are passed through to the editor.')
    }),
    (args, invoke) => invoke('replayRecording', [args.recording], 120_000)
  )
];

/**
 * @param {string} name
 * @param {string} description
 * @param {import('zod').ZodType} schema
 * @param {(args: Record<string, unknown>, invoke: ToolInvoke) => Promise<unknown>} run
 * @returns {DevtoolsTool}
 */
function tool(name, description, schema, run) {
  return {
    name,
    description,
    inputSchema: jsonSchema(schema),
    schema,
    run,
    timeoutMs: () => defaultTimeoutMs
  };
}

/** Object schema. Source-specific requirements stay in the refinement so the MCP root stays `type: object`. */
function readPixelsSchema() {
  return z.strictObject({
    source: z.enum(['presented', 'layer']).describe('presented reads the canvas, including paper. layer reads stored pixels or a mask.'),
    layerId: z.string().min(1).optional().describe('Raster layer or mask owner id. Required when source is layer.'),
    rect: rect.optional(),
    target: z.enum(['pixels', 'mask']).optional().describe('layer only. Defaults to pixels.')
  }).superRefine((value, ctx) => {
    if (value.source === 'layer' && value.layerId === undefined) {
      ctx.addIssue({ code: 'custom', path: ['layerId'], message: 'layerId is required when source is layer.' });
    }

    if (value.source === 'presented' && value.layerId !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['layerId'], message: 'layerId is only valid when source is layer.' });
    }

    if (value.source === 'presented' && value.target !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['target'], message: 'target is only valid when source is layer.' });
    }
  });
}

/** @param {unknown} value */
function failedOperator(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('status' in value)) {
    return false;
  }

  return value.status === 'unknown-operator'
    || value.status === 'invalid-params'
    || value.status === 'disabled'
    || value.status === 'failed';
}

/** @param {unknown} value */
function editorTimeoutMs(value) {
  const requested = typeof value === 'number' ? value : defaultTimeoutMs;
  return Math.min(Math.max(1, requested), maxEditorTimeoutMs);
}

/** @param {Record<string, unknown>} args */
function assertPixelRect(args) {
  const rect = args.rect;

  if (!rect || typeof rect !== 'object') {
    return;
  }

  const width = 'width' in rect ? rect.width : undefined;
  const height = 'height' in rect ? rect.height : undefined;
  const channels = args.source === 'layer' && args.target === 'mask' ? 1 : 4;

  if (typeof width !== 'number' || typeof height !== 'number') {
    return;
  }

  assertPixelBudget(width, height, channels, 'rect');
}

/**
 * Device-pixel size from `paint_state`. Missing or non-numeric sizes are refused
 * so a whole-frame read cannot skip the byte budget.
 *
 * @param {unknown} state
 * @returns {{ width: number, height: number } | undefined}
 */
function presentedFrame(state) {
  if (!state || typeof state !== 'object' || !('presented' in state)) {
    return undefined;
  }

  const presented = state.presented;

  if (!presented || typeof presented !== 'object') {
    return undefined;
  }

  const width = 'width' in presented ? presented.width : undefined;
  const height = 'height' in presented ? presented.height : undefined;

  if (typeof width !== 'number' || typeof height !== 'number' || !Number.isFinite(width) || !Number.isFinite(height)) {
    return undefined;
  }

  return { width, height };
}

/**
 * @param {number} width
 * @param {number} height
 * @param {number} channels
 * @param {string} label
 */
function assertPixelBudget(width, height, channels, label) {
  if (pixelRectFits(width, height, channels)) {
    return;
  }

  const encoded = encodedPixelBytes(width, height, channels);
  const budget = maxPayloadBytes - pixelFrameOverheadBytes;
  const size = Number.isFinite(encoded) ? String(encoded) : 'too many';
  throw new Error(
    `paint_read_pixels ${label} ${width}×${height} encodes to about ${size} bytes, above the ${budget}-byte budget. Request a smaller rect.`
  );
}

/** @param {import('zod').ZodType} schema */
function jsonSchema(schema) {
  const document = z.toJSONSchema(schema, { target: 'draft-07' });
  const { $schema: _schema, ...rest } = document;
  return rest;
}

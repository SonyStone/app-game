import { z } from 'zod';

/**
 * @typedef {(method: string, args?: unknown[], timeoutMs?: number) => Promise<unknown>} ToolInvoke
 * @typedef {{
 *   name: string,
 *   description: string,
 *   inputSchema: Record<string, unknown>,
 *   timeoutMs: (args: Record<string, unknown>) => number,
 *   run: (args: Record<string, unknown>, invoke: ToolInvoke) => Promise<unknown>
 * }} DevtoolsTool
 */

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
    (args, invoke) => invoke('dispatch', args.params === undefined ? [args.id] : [args.id, args.params])
  ),
  tool(
    'paint_wait_settled',
    'Waits until rendering and, by default, the IndexedDB checkpoint have caught up. Returns the editor snapshot.',
    z.strictObject({
      persisted: z.boolean().optional().describe('When true, the checkpoint must finish. Defaults to true.'),
      timeoutMs: z.number().positive().finite().max(2_147_483_647).optional()
        .describe('How long the editor may take, in milliseconds. Defaults to 30000.')
    }),
    (args, invoke) => {
      const options = {};

      if (args.persisted !== undefined) {
        options.persisted = args.persisted;
      }

      if (args.timeoutMs !== undefined) {
        options.timeoutMs = args.timeoutMs;
      }

      const timeoutMs = (typeof args.timeoutMs === 'number' ? args.timeoutMs : defaultTimeoutMs) + 5_000;
      return invoke('waitSettled', Object.keys(options).length ? [options] : [], timeoutMs);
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
    z.discriminatedUnion('source', [
      z.strictObject({
        source: z.literal('presented').describe('The canvas, including paper and overlays.'),
        rect: rect.optional()
      }),
      z.strictObject({
        source: z.literal('layer').describe('Stored layer pixels or a mask, in document coordinates.'),
        layerId: z.string().min(1).describe('Raster layer or mask owner id.'),
        rect: rect.optional(),
        target: z.enum(['pixels', 'mask']).optional().describe('Defaults to pixels.')
      })
    ]),
    (args, invoke) => {
      if (args.source === 'presented') {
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

/** @param {import('zod').ZodType} schema */
function jsonSchema(schema) {
  const document = z.toJSONSchema(schema, { target: 'draft-07' });
  const { $schema: _schema, ...rest } = document;
  return rest;
}

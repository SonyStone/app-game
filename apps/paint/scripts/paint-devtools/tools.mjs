import { z } from 'zod';
import { generatePen, generateSchema, librarySchema, penLibrary } from './penLibrary.mjs';
import { benchmarkBrush, benchmarkSchema, replayPen, replaySchema } from './penBenchmark.mjs';
import { compareStrokes } from './strokeCompare.mjs';
import { concretePropertyAddressSchema } from '../../src/features/properties/propertyAddress.mjs';
import { captureScreenshot, comparePngs, exportPaintFile, exportPaintIntents, loadPaintFile, replayPaintInput } from './artifacts.mjs';
import {
  encodedPixelBytes,
  maxBridgeTimeoutMs,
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

/** Preserves a structured editor refusal on the MCP error result. */
export class DevtoolsActionError extends Error {
  /**
   * @param {Record<string, unknown> & { error?: { message: string } }} outcome
   */
  constructor(outcome) {
    const message = outcome.error?.message ?? outcome.reason ?? outcome.message ?? outcome.status ?? 'failed';
    super(message);
    this.name = 'DevtoolsActionError';
    this.outcome = outcome;
  }
}

const defaultTimeoutMs = 30_000;
const sessionId = z.string().min(1).max(200).regex(/^[^\u0000-\u001f]+$/).optional()
  .describe('Tab ID from paint_sessions. Required when several tabs are connected.');
const bridgeTimeout = z.number().int().positive().max(maxBridgeTimeoutMs).optional();
const path = z.string().min(1).optional();
const captureOptions = {
  target: z.enum(['presented', 'composed', 'layer']).default('presented')
    .describe('Presented canvas, transparent composition, or one stored layer.'),
  layerId: z.string().min(1).optional(),
  outputDir: path
};

const rect = z.strictObject({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number()
}).describe('Pixel rectangle. Omit for the whole frame or stored layer bounds.');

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
    'Lists live operators with their JSON input schema, paramsOptional, modal policy, scope, and enabled state. Operators marked hostOnly require a host value and cannot run through paint_dispatch.',
    z.strictObject({}),
    (_args, invoke) => invoke('listOperators')
  ),
  tool(
    'paint_properties',
    'Lists current property values, schemas, availability, and write policies. Use a layer ID or concrete keys for live layer values. Request pen.pressureCurve by key for the device calibration.',
    z.strictObject({
      keys: z.array(z.string().min(1)).optional().describe('Exact keys such as "brush.size" or "layer[layer-1].opacity".'),
      layerId: z.string().min(1).optional().describe('Selects the live properties of this layer or folder.')
    }),
    ({ keys, layerId }, invoke) => invoke('listProperties', keys === undefined && layerId === undefined ? [] : [{ keys, layerId }])
  ),
  tool(
    'paint_set_property',
    'Sets a property in the units reported by paint_properties. Provide exactly one of path or key. Correlated writes return status and requestId.',
    z.strictObject({
      key: z.string().min(1).optional().describe('Exact legacy key of an editable property.'),
      path: concretePropertyAddressSchema.optional().describe('Concrete structured address from paint_properties.'),
      value: z.json().describe('Value in the property schema and units, such as 0.5 for 50% opacity.')
    }).refine(({ key, path }) => (key === undefined) !== (path === undefined), 'Provide exactly one of path or key.'),
    async ({ key, path, value }, invoke) => requireOperatorSuccess(await invoke('setProperty', [path ?? key, value]))
  ),
  tool(
    'paint_dispatch',
    'Runs an operator by id and returns its settlement with status and requestId. Pass params when required.',
    z.strictObject({
      id: z.string().min(1).describe('Operator id, for example "history.undo" or "tool.choose".'),
      params: z.unknown().optional().describe('Argument object for the operator. Omit it when the operator takes none.')
    }),
    async (args, invoke) => requireOperatorSuccess(
      await invoke('dispatch', args.params === undefined ? [args.id] : [args.id, args.params])
    )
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
    z.strictObject({ timeoutMs: bridgeTimeout }),
    (args, invoke) => invoke('getDocumentHash', [], args.timeoutMs)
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
  localTool(
    'paint_pen_library',
    'Lists Paint recording IDs. Supply recordingId for one-based complete canvas pen strokes, timing, pressure, tilt and raw/coalesced counts. Works offline.',
    librarySchema, penLibrary
  ),
  localTool(
    'paint_pen_generate',
    'Saves one pen-only recording in a new directory (temporary by default). Preserves sample batches and timing variation. Pass the returned source to paint_pen_replay or paint_brush_benchmark. Use a dense stroke for curves.',
    generateSchema, generatePen
  ),
  tool(
    'paint_pen_replay',
    'Draws and autosaves one pen contact (up to 30 s) with the current brush. Ignores keyboard modifiers. Pass source {recordingId,index} or {path}. Returns a receipt, frame costs, input ages and committed hash.',
    replaySchema, replayPen
  ),
  tool(
    'paint_brush_benchmark',
    'Use a disposable Paint tab. Repeats the same pen stroke with the current brush, undoing and verifying each run. Replaces redo history. Returns input ages to GPU completion, frame timings, budget failures, hash stability and a composed PNG.',
    benchmarkSchema, benchmarkBrush
  ),
  tool(
    'paint_stroke_compare',
    'Compare aligned transparent stroke PNGs, or compare against the live composition. Returns an RGBA diff, lost/added ink, gaps, max width and center shifts in pixels across the longer axis.',
    z.strictObject({
      expectedPath: path.unwrap(),
      actualPath: path.describe('Omit to capture the live transparent composition.'),
      outputDir: path,
      threshold: z.number().int().min(0).max(255).default(0).describe('Per-channel tolerance for the RGBA diff.'),
      alphaThreshold: z.number().int().min(1).max(255).default(16).describe('Minimum alpha for a pixel to count as ink in geometry metrics.')
    }), compareStrokes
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
    'Reads the page trace and cached breadcrumbs. Use breadcrumbsOnly during a hang.',
    z.strictObject({
      clear: z.boolean().optional().describe('Clears the page trace before reading it.'),
      breadcrumbsOnly: z.boolean().optional()
        .describe('Reads cached activity without calling the page. Pass sessionId for a recently disconnected tab.'),
      timeoutMs: bridgeTimeout.describe('Page reply budget in milliseconds. Defaults to 2000.')
    }).refine(({ clear, breadcrumbsOnly }) => !(clear && breadcrumbsOnly), {
      path: ['clear'], message: 'Clearing the trace requires a page reply.'
    }),
    readTrace
  ),
  tool(
    'paint_replay',
    'Replays a legacy DOM recording or runs a paint-intents tape in isolation against its own baseline. Tape replay returns committed hashes. Setting apply replaces the open drawing and autosave persists it.',
    z.strictObject({
      recording: z.looseObject({
        version: z.literal(1),
        id: z.string().min(1),
        events: z.array(z.unknown())
      }).optional().describe('Version 1 DOM input recording for the open drawing.'),
      tape: z.looseObject({ header: z.looseObject({ schema: z.literal('paint-intents') }), body: z.array(z.unknown()) })
        .optional().describe('Inline paint-intents tape.'),
      path: path.describe('Path to a paint-intents JSON file.'),
      apply: z.boolean().optional().describe('Replace the open drawing with the tape result and autosave it. Defaults to false.')
    }).refine(({ recording, tape, path }) => [recording, tape, path].filter(Boolean).length === 1, {
      message: 'Supply one of recording, tape or path.'
    }),
    replayPaintInput
  ),
  localTool('paint_launch', 'Opens Chrome on the selected Paint server. If none exists, starts Vite with HMR and file watching disabled. Restart that server after edits. /__performance needs HMR. Returns launchId for closing and sessionId for editor calls.',
    z.strictObject({
      url: z.url({ protocol: /^https?$/ }).optional().describe('Select a registered server by URL when several serve this worktree.'),
      cdp: z.boolean().optional().describe('Expose a loopback Chrome debugging port and return its endpoints. Defaults to false.'),
      headed: z.boolean().optional().describe('Show the Chrome window. Defaults to headless.'),
      path: z.string().regex(/^\/(?![\/\\])/).refine(p => new URL(p, 'http://localhost').origin === 'http://localhost')
        .optional().describe('Path on the selected server, including optional query parameters.')
    }), (args, invoke) => invoke('launch', [args])),
  localTool('paint_close', 'Closes Chrome for a launch issued by this MCP. Its Vite server stops after the last attached launch closes. Repeated closes succeed.',
    z.strictObject({ launchId: z.string().min(1) }), ({ launchId }, invoke) => invoke('closeLaunch', [launchId])),
  tool('paint_sessions', 'Lists connected Paint tabs. A sessionId filters the list.', z.strictObject({}),
    (_args, invoke) => invoke('sessions')),
  tool('paint_telemetry', 'Enables telemetry and reads its latest sample, or null while pending.', z.strictObject({}),
    (_args, invoke) => invoke('getTelemetry')),
  tool('paint_layer_tile_hashes', 'Hashes committed tiles by layer or mask ID.', z.strictObject({}),
    (_args, invoke) => invoke('getLayerTileHashes')),
  tool(
    'paint_read_composed', 'Reads premultiplied RGBA before paper and overlays.', z.strictObject({ rect: rect.optional() }),
    (args, invoke) => {
      assertPixelRect(args);
      return invoke('readComposedPixels', args.rect === undefined ? [] : [args.rect]);
    }
  ),
  tool('paint_last_receipt', 'Reads the latest edit receipt, or null.', z.strictObject({}),
    (_args, invoke) => invoke('getLastReceipt')),
  tool(
    'paint_inject_fault', 'Triggers a native GPU fault or fails the next persisted settlement checkpoint.',
    z.strictObject({ fault: z.enum(['device-lost', 'renderer-error', 'storage-error']) }),
    (args, invoke) => invoke('injectFault', [args.fault])
  ),
  tool(
    'paint_start_intents',
    'Starts recording Paint input after capturing the current drawing and tool state. The tape may contain private drawing pixels, imported files, and brush pack resources. Existing undo/redo history is opt-in.',
    z.strictObject({
      history: z.boolean().optional().describe('Include existing undo/redo history and its selected source. Defaults to false.'),
      seed: z.number().int().min(0).max(0xffff_ffff).optional().describe('Optional scenario label stored on the tape.')
    }),
    async (args, invoke) => {
      await invoke('startIntents', [args], 120_000);
      return { recording: true };
    }
  ),
  tool(
    'paint_export_intents',
    'Stops an explicit recording and writes a paint-intents JSON file. The tape contains a baseline .paint drawing, tool and clipboard state, imported files, brush pack resources, and existing undo/redo history if requested at start. An incomplete recording fails export.',
    z.strictObject({ path }), exportPaintIntents
  ),
  tool(
    'paint_export_file',
    "Writes a .paint file and returns its path, byte size, and document hash. Relative paths resolve against the MCP server's cwd. An existing file at the destination is overwritten.",
    z.strictObject({ path }), exportPaintFile
  ),
  tool(
    'paint_load_file',
    "Loads a .paint file from disk, replaces the open document, and waits for it to settle. Relative paths resolve against the MCP server's cwd.",
    z.strictObject({ path: path.unwrap() }), loadPaintFile
  ),
  tool('paint_execution_mode', 'Reads the current engine execution mode.', z.strictObject({}),
    (_args, invoke) => invoke('executionMode')),
  tool(
    'paint_screenshot',
    "Writes a uniquely named PNG of the canvas, composition, or a layer. Relative output directories resolve against the MCP server's cwd.",
    z.strictObject(captureOptions).superRefine(validateCaptureOptions), captureScreenshot
  ),
  tool(
    'paint_visual_diff', 'Compares a reference PNG with a PNG on disk or a fresh capture.',
    z.strictObject({
      ...captureOptions,
      target: captureOptions.target.unwrap().optional(),
      expectedPath: path.unwrap(),
      actualPath: path.describe('Omit to capture the current canvas or layer.'),
      threshold: z.number().int().min(0).max(255).default(0).describe('Ignore per-channel differences up to this value.')
    }).superRefine((args, ctx) => {
      validateCaptureOptions(args, ctx);
      if (args.actualPath && (args.target || args.layerId)) {
        ctx.addIssue({ code: 'custom', path: ['actualPath'], message: 'target and layerId require a fresh capture.' });
      }
    }),
    comparePngs
  ),
  tool(
    'paint_render_graph', 'Reads the last viewport frame’s pass order, resources, and available GPU timings. Graphs are built only while asked for: the first call arms them for 10 seconds (each call renews it) and may return {pending: true} before a frame has presented, so call again for the data.',
    z.strictObject({}), (_args, invoke) => invoke('getRenderGraph')
  ),
  tool('paint_ui_state', "Reads the LEGO studio's workspace, panels, parts, client rectangles, open overlays, and mounted semantic nodes with IDs, roles, names, property bindings and available actions.",
    z.strictObject({}), (_args, invoke) => invoke('getUiState')),
  tool(
    'paint_ui_hit_test', 'Finds the topmost LEGO overlay, part, panel, or board at a client coordinate in CSS pixels.',
    z.strictObject({ x: z.number(), y: z.number() }),
    ({ x, y }, invoke) => invoke('hitTest', [{ x, y }])
  ),
  tool(
    'paint_ui_act', 'Runs a LEGO studio action. Use invoke with a nodeId and op from paint_ui_state.nodes to run a mounted component action. selectPart with partId taps the part. With partIds it replaces the selection without tapping.',
    z.strictObject({
      action: z.looseObject({ type: z.string().min(1) })
        .describe('UI action, for example {"type":"invoke","nodeId":"board","op":"openCatalog","args":["parts"]}. args is an optional positional array.')
    }),
    runLegoAction
  )
];

/**
 * @param {string} name
 * @param {string} description
 * @param {import('zod').ZodObject} schema
 * @param {(args: Record<string, unknown>, invoke: ToolInvoke) => Promise<unknown>} run
 * @returns {DevtoolsTool}
 */
function tool(name, description, schema, run) {
  const input = schema.safeExtend({ sessionId }).meta(schema.meta() ?? {});
  return localTool(name, description, input, run);
}

/** Defines a tool whose arguments have no implicit tab selection. */
function localTool(name, description, schema, run) {
  return {
    name,
    description,
    inputSchema: jsonSchema(schema),
    schema,
    run,
    timeoutMs: () => defaultTimeoutMs
  };
}

function validateCaptureOptions({ target, layerId }, ctx) {
  if ((target === 'layer') !== (layerId !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['layerId'], message: 'layerId is required for a layer capture and valid only there.' });
  }
}

async function readTrace(args, invoke) {
  const timeout = args.timeoutMs ?? 2_000;
  if (args.breadcrumbsOnly) {
    return invoke('getBreadcrumbs', [], timeout);
  }

  if (args.clear) {
    await invoke('clearTrace', [], timeout);
  }

  return invoke('getTrace', [], timeout);
}

/** Runs a {@link import('../../src/variants/lego/debug/legoDebug.ts').LegoUiAction} and preserves structured refusals. */
async function runLegoAction({ action }, invoke) {
  const outcome = /** @type {import('../../src/variants/lego/debug/legoDebug.ts').LegoUiActionResult} */ (
    await invoke('act', [action])
  );
  if (outcome.ok === false) {
    throw new DevtoolsActionError(outcome);
  }

  return outcome;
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
function requireOperatorSuccess(value) {
  if (value && typeof value === 'object' && !Array.isArray(value) && 'status' in value) {
    if (value.status === 'accepted') {
      const reason = 'reason' in value && typeof value.reason === 'string' ? value.reason : undefined;
      return { ...value, message: reason ? `Unconfirmed: ${reason}` : 'Operation unconfirmed.' };
    }

    if (value.status === 'refused' || (value.status === 'rolled-back' && value.canceledModal !== true)) {
      throw new DevtoolsActionError(/** @type {Record<string, unknown>} */ (value));
    }
  }

  return value;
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
  const document = z.toJSONSchema(schema, { target: 'draft-07', io: 'input' });
  const { $schema: _schema, ...rest } = document;
  return rest;
}

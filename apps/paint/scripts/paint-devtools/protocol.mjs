import { DevtoolsActionError, devtoolsTools } from './tools.mjs';
import { DevtoolsBridgeError } from './bridgeClient.mjs';

/**
 * @typedef {{ invoke: (method: string, args: unknown[], timeoutMs: number, sessionId?: string, selected?: (id: string) => void, signal?: AbortSignal) => Promise<unknown> }} McpDeps
 */

/**
 * Revisions this server implements. 2025-03-26 required JSON-RPC batches, which
 * this server rejects, so it is not offered. A client that asks for it is
 * answered with the latest revision here. 2025-06-18 dropped the batch requirement.
 */
export const supportedProtocolVersions = ['2024-11-05', '2025-06-18'];
const parseError = -32700;
const invalidRequest = -32600;
const methodNotFound = -32601;
const invalidParams = -32602;
const internalError = -32603;

/**
 * One MCP JSON-RPC session. `handle` returns a response object, or null when the
 * message is a notification. Tool failures use `isError` on the result. Invalid
 * arguments and unknown tools are JSON-RPC errors.
 *
 * @param {McpDeps} deps
 */
export function createMcpSession(deps) {
  let initialized = false;

  return {
    /** @param {unknown} message @param {AbortSignal} [signal] */
    async handle(message, signal) {
      const request = readRequest(message);

      if (request.error) {
        return rpcError(request.id ?? null, request.code, request.error);
      }

      if (request.notification && request.method === 'notifications/initialized') {
        return null;
      }

      if (request.notification) {
        return null;
      }

      try {
        return await dispatch(request, signal);
      } catch (error) {
        return rpcError(request.id, internalError, errorText(error));
      }
    }
  };

  /**
   * @param {{ id: string | number | null, method: string, params: unknown }} request
   * @param {AbortSignal} [signal]
   */
  async function dispatch(request, signal) {
    if (request.method === 'ping') {
      return rpcResult(request.id, {});
    }

    if (request.method === 'initialize') {
      const negotiated = negotiateInitialize(request.params);

      if (negotiated.error) {
        return rpcError(request.id, invalidParams, negotiated.error);
      }

      initialized = true;
      return rpcResult(request.id, negotiated.result);
    }

    if (!initialized) {
      return rpcError(request.id, invalidRequest, 'Expected initialize before other requests.');
    }

    if (request.method === 'tools/list') {
      return rpcResult(request.id, {
        tools: devtoolsTools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
      });
    }

    if (request.method === 'tools/call') {
      return callTool(request.id, request.params, signal);
    }

    return rpcError(request.id, methodNotFound, `Unknown method: ${request.method}`);
  }

  /** @param {string | number | null} id @param {unknown} params @param {AbortSignal} [signal] */
  async function callTool(id, params, signal) {
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      return rpcError(id, invalidParams, 'tools/call params must be an object.');
    }

    const name = 'name' in params ? params.name : undefined;

    if (typeof name !== 'string' || !name) {
      return rpcError(id, invalidParams, 'Tool name must be a string.');
    }

    const found = devtoolsTools.find((candidate) => candidate.name === name);

    if (!found) {
      return rpcError(id, invalidParams, `Unknown tool: ${name}`);
    }

    const rawArgs = 'arguments' in params ? params.arguments : undefined;
    const args = rawArgs == null ? {} : rawArgs;
    const parsed = found.schema.safeParse(args);

    if (!parsed.success) {
      return rpcError(id, invalidParams, `Invalid arguments for ${name}: ${formatZodError(parsed.error)}`);
    }

    try {
      let sessionId = parsed.data.sessionId;
      const value = await found.run(parsed.data, (method, methodArgs = [], timeoutMs = found.timeoutMs(parsed.data)) =>
        deps.invoke(method, methodArgs, timeoutMs, sessionId, (id) => { sessionId ??= id; }, signal));
      return rpcResult(id, content(value));
    } catch (error) {
      if (error instanceof DevtoolsActionError) {
        return rpcResult(id, content(error.outcome, true));
      }

      if (error instanceof DevtoolsBridgeError) {
        return rpcResult(id, content({
          error: error.message, code: error.code,
          ...(error.sessionId && { sessionId: error.sessionId, breadcrumbs: error.breadcrumbs }),
          ...(error.disconnectedAt !== undefined && { disconnectedAt: error.disconnectedAt })
        }, true));
      }

      return rpcResult(id, content({ error: errorText(error) }, true));
    }
  }
}

/** JSON-RPC parse error. `id` is null, as the request could not be read. */
export function parseErrorResponse() {
  return rpcError(null, parseError, 'Parse error');
}

/**
 * Validates `initialize` before the session is marked ready. Requires
 * `protocolVersion`, a `capabilities` object, and `clientInfo` with string
 * `name` and `version`. An unsupported version negotiates to the latest
 * supported one.
 *
 * @param {unknown} params
 * @returns {{ error: string } | { result: Record<string, unknown> }}
 */
function negotiateInitialize(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    return { error: 'initialize params must be an object with protocolVersion, capabilities, and clientInfo.' };
  }

  if (!('protocolVersion' in params) || typeof params.protocolVersion !== 'string' || !params.protocolVersion) {
    return { error: 'initialize params.protocolVersion must be a string.' };
  }

  if (!('capabilities' in params) || !isJsonObject(params.capabilities)) {
    return { error: 'initialize params.capabilities must be an object.' };
  }

  if (!('clientInfo' in params) || !isJsonObject(params.clientInfo)) {
    return { error: 'initialize params.clientInfo must be an object with name and version strings.' };
  }

  const info = params.clientInfo;

  if (typeof info.name !== 'string' || !info.name || typeof info.version !== 'string' || !info.version) {
    return { error: 'initialize params.clientInfo name and version must be strings.' };
  }

  const requested = params.protocolVersion;
  const protocolVersion = supportedProtocolVersions.includes(requested)
    ? requested
    : supportedProtocolVersions[supportedProtocolVersions.length - 1];

  return {
    result: {
      protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'paint-devtools', version: '0.0.0' },
      instructions: 'Drives the live Paint editor. Use paint_launch to open Paint in Chrome, or connect to a tab on the selected dev server. Launch this MCP server with node apps/paint/scripts/paint-devtools-mcp.mjs so stdout stays JSON-RPC only.'
    }
  };
}

/**
 * @param {unknown} message
 * @returns {{
 *   error?: string,
 *   code?: number,
 *   id?: string | number | null,
 *   notification?: boolean,
 *   method?: string,
 *   params?: unknown
 * }}
 */
function readRequest(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return { error: 'Request must be a JSON object.', code: invalidRequest, id: null };
  }

  const record = /** @type {Record<string, unknown>} */ (message);

  if (record.jsonrpc !== '2.0') {
    return { error: 'jsonrpc must be "2.0".', code: invalidRequest, id: idOf(record) };
  }

  if (typeof record.method !== 'string' || !record.method) {
    return { error: 'method must be a string.', code: invalidRequest, id: idOf(record) };
  }

  if (!Object.hasOwn(record, 'id')) {
    return { notification: true, method: record.method, params: record.params };
  }

  const id = requestId(record.id);

  if (!id) {
    return { error: 'id must be a string or an integer.', code: invalidRequest, id: null };
  }

  return { id: id.value, method: record.method, params: record.params };
}

/**
 * JSON-RPC request ids are strings or integers. `null`, fractions, and other
 * JSON types are rejected so they are not echoed into a response.
 *
 * @param {unknown} value
 * @returns {{ value: string | number } | undefined}
 */
function requestId(value) {
  if (typeof value === 'string') {
    return { value };
  }

  if (typeof value === 'number' && Number.isInteger(value)) {
    return { value };
  }

  return undefined;
}

/** @param {unknown} value */
function isJsonObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** @param {Record<string, unknown>} record */
function idOf(record) {
  if (!Object.hasOwn(record, 'id')) {
    return null;
  }

  return requestId(record.id)?.value ?? null;
}

/** @param {string | number | null} id @param {unknown} result */
function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

/** @param {string | number | null} id @param {number} code @param {string} message */
function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/** @param {unknown} value @param {boolean} [isError] */
function content(value, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(value ?? null) }],
    ...(isError ? { isError: true } : {})
  };
}

/** @param {{ issues: { path: PropertyKey[], message: string }[] }} error */
function formatZodError(error) {
  return error.issues.map((issue) => {
    const path = issue.path.length ? issue.path.map(String).join('.') : 'arguments';
    return `${path}: ${issue.message}`;
  }).join('; ');
}

/** @param {unknown} error */
function errorText(error) {
  if (error instanceof Error && error.message) {
    return error.message;
  }

  return String(error);
}

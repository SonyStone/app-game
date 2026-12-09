import { devtoolsTools } from './tools.mjs';

/**
 * @typedef {{ invoke: (method: string, args: unknown[], timeoutMs: number) => Promise<unknown> }} McpDeps
 */

const protocolVersions = ['2024-11-05', '2025-03-26', '2025-06-18'];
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
    /** @param {unknown} message */
    async handle(message) {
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
        return await dispatch(request);
      } catch (error) {
        return rpcError(request.id, internalError, errorText(error));
      }
    }
  };

  /**
   * @param {{ id: string | number | null, method: string, params: unknown }} request
   */
  async function dispatch(request) {
    if (request.method === 'ping') {
      return rpcResult(request.id, {});
    }

    if (request.method === 'initialize') {
      initialized = true;
      return rpcResult(request.id, initializeResult(request.params));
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
      return callTool(request.id, request.params);
    }

    return rpcError(request.id, methodNotFound, `Unknown method: ${request.method}`);
  }

  /** @param {string | number | null} id @param {unknown} params */
  async function callTool(id, params) {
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
      const value = await found.run(parsed.data, (method, methodArgs = [], timeoutMs = found.timeoutMs(parsed.data)) =>
        deps.invoke(method, methodArgs, timeoutMs));
      return rpcResult(id, content(value));
    } catch (error) {
      return rpcResult(id, content({ error: errorText(error) }, true));
    }
  }
}

/** JSON-RPC parse error. `id` is null, as the request could not be read. */
export function parseErrorResponse() {
  return rpcError(null, parseError, 'Parse error');
}

/** @param {unknown} params */
function initializeResult(params) {
  const requested = params && typeof params === 'object' && 'protocolVersion' in params
    ? params.protocolVersion
    : undefined;
  const protocolVersion = typeof requested === 'string' && protocolVersions.includes(requested)
    ? requested
    : protocolVersions[0];

  return {
    protocolVersion,
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: 'paint-devtools', version: '0.0.0' },
    instructions: 'Drives the live Paint editor. Start it with pnpm --filter @app-game/paint dev, open it in a browser, then call the paint_* tools.'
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

  const id = record.id;

  if (id !== null && typeof id !== 'string' && typeof id !== 'number') {
    return { error: 'id must be a string, number, or null.', code: invalidRequest, id: null };
  }

  return { id, method: record.method, params: record.params };
}

/** @param {Record<string, unknown>} record */
function idOf(record) {
  if (!Object.hasOwn(record, 'id')) {
    return null;
  }

  const id = record.id;
  return id === null || typeof id === 'string' || typeof id === 'number' ? id : null;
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

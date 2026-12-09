import { createPaintBridge } from './bridgeClient.mjs';
import { createFrameDecoder, encodeFrame } from './frames.mjs';
import { createMcpSession, parseErrorResponse } from './protocol.mjs';

/**
 * @param {{
 *   argv?: string[],
 *   env?: Record<string, string | undefined>,
 *   input: NodeJS.ReadableStream,
 *   output: NodeJS.WritableStream,
 *   error?: NodeJS.WritableStream,
 *   createBridge?: (url: string) => Pick<ReturnType<typeof createPaintBridge>, 'call'> & Partial<Pick<ReturnType<typeof createPaintBridge>, 'sessions' | 'close'>>,
 *   exit?: (code: number) => void
 * }} io
 */
export function startPaintDevtoolsMcp(io) {
  const url = readDevtoolsUrl(io.argv ?? [], io.env ?? {});
  // The token is read on each connection inside the bridge. A missing dev server
  // must not exit this process: the next tool call tries again.
  const bridge = (io.createBridge ?? ((target) => createPaintBridge({
    url: target,
    env: io.env
  })))(url);
  const session = createMcpSession({
    invoke: (method, args, timeoutMs, sessionId, selected) => method === 'sessions' && bridge.sessions
      ? bridge.sessions(sessionId)
      : bridge.call(method, args, timeoutMs, sessionId, selected)
  });
  const decoder = createFrameDecoder();
  let queue = Promise.resolve();
  let initialization = queue;
  // stdout is reserved for protocol frames. Logs stay on stderr.
  io.error?.write(`Paint DevTools MCP at ${url}\n`);

  io.input.on('data', (chunk) => {
    /** @type {ReturnType<typeof decoder.push>} */
    let frames;

    try {
      frames = decoder.push(chunk);
    } catch (error) {
      io.error?.write(`${error instanceof Error ? error.message : String(error)}\n`);
      return;
    }

    for (const frame of frames) {
      enqueueFrame(frame);
    }
  });
  io.input.on('end', () => {
    bridge.close?.();
    io.exit?.(0);
  });

  return { url };

  /** @param {ReturnType<typeof decoder.push>[number]} frame */
  function enqueueFrame(frame) {
    let message;
    try {
      message = frame.error ? undefined : JSON.parse(frame.text);
    } catch {
      // Report the parse error in order with the regular RPC responses.
    }

    const run = async () => {
      if (message === undefined) {
        write(parseErrorResponse(), frame.framing);
        if (frame.fatal) {
          io.error?.write(`${frame.error}\n`);
        }

        return;
      }

      const response = await session.handle(message);
      if (response) {
        write(response, frame.framing);
      }
    };
    const report = (error) => io.error?.write(`${error instanceof Error ? error.message : String(error)}\n`);

    // A stuck editor call must not delay a read of out-of-band diagnostics.
    if (isDiagnosticRead(message)) {
      void initialization.then(run).catch(report);
      return;
    }

    queue = queue.then(run).catch(report);
    if (message?.method === 'initialize') {
      initialization = queue;
    }
  }

  /** @param {unknown} message @param {'ndjson' | 'content-length'} framing */
  function write(message, framing) {
    io.output.write(encodeFrame(message, framing));
  }
}

function isDiagnosticRead(message) {
  if (message?.method !== 'tools/call') {
    return false;
  }

  return message.params?.name === 'paint_sessions' ||
    (message.params?.name === 'paint_trace' && message.params.arguments?.clear !== true);
}

/**
 * `--url` wins over `PAINT_DEVTOOLS_URL`. The default is the Paint dev server.
 *
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 */
export function readDevtoolsUrl(argv, env) {
  let url = env.PAINT_DEVTOOLS_URL || 'http://127.0.0.1:3030';

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === '--url') {
      const next = argv[index + 1];

      if (!next) {
        throw new Error('Missing value for --url.');
      }

      url = next;
      index += 1;
      continue;
    }

    if (arg?.startsWith('--url=')) {
      url = arg.slice('--url='.length);
    }
  }

  url = url.replace(/\/$/, '');
  const parsed = new URL(url);

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Paint DevTools URL must be http or https, got ${parsed.protocol}`);
  }

  return parsed.origin;
}

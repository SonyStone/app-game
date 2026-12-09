import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { paintDevtoolsSocketPath } from '../../src/features/debug/devtoolsPath';
import { expect, test } from './support/fixtures';

const script = fileURLToPath(new URL('../../scripts/paint-devtools-mcp.mjs', import.meta.url));

test('MCP server drives the live editor through the dev bridge', async ({ paint, baseURL }) => {
  if (!baseURL) {
    throw new Error('Playwright baseURL is required.');
  }

  await paint.goto();
  const mcp = startDevtoolsMcp(baseURL);

  try {
    const initialized = await mcp.request<{
      serverInfo: { name: string };
      capabilities: { tools: { listChanged: boolean } };
    }>('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'paint-e2e', version: '0.0.0' }
    });
    expect(initialized.serverInfo).toMatchObject({ name: 'paint-devtools' });
    expect(initialized.capabilities.tools.listChanged).toBe(false);
    mcp.notify('notifications/initialized');

    const listed = await mcp.request<{
      tools: { name: string; inputSchema: { type?: string; additionalProperties?: boolean } }[];
    }>('tools/list');
    const names = listed.tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining([
      'paint_list_operators',
      'paint_dispatch',
      'paint_wait_settled',
      'paint_document_hash',
      'paint_synth_stroke',
      'paint_inspect_pixel'
    ]));
    expect(listed.tools.find((tool) => tool.name === 'paint_dispatch')?.inputSchema)
      .toMatchObject({ type: 'object', additionalProperties: false });

    await expect.poll(async () => {
      try {
        await mcp.call('paint_list_operators', {}, 5_000);
        return 'ready';
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }, { timeout: 20_000 }).toBe('ready');

    const operators = await mcp.call<{ id: string }[]>('paint_list_operators');
    expect(operators).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'history.undo', enabled: expect.any(Boolean) }),
      expect.objectContaining({ id: 'history.redo' })
    ]));

    const baseline = await mcp.call<string>('paint_document_hash');
    expect(typeof baseline).toBe('string');
    await mcp.call('paint_synth_stroke', {
      stroke: {
        coordinates: 'viewport',
        points: [
          { x: 380, y: 320, time: 0, pressure: 0.9 },
          { x: 460, y: 340, time: 60, pressure: 0.9 },
          { x: 540, y: 360, time: 120, pressure: 0.9 }
        ]
      }
    });
    await mcp.call('paint_wait_settled', { persisted: true });
    const painted = await mcp.call<string>('paint_document_hash');
    expect(painted).not.toBe(baseline);

    const inspected = await mcp.call<Record<string, unknown>>('paint_inspect_pixel', { x: 0, y: 0 });
    expect(inspected).toMatchObject({
      point: { x: 0, y: 0 },
      inBounds: true,
      documentHash: painted,
      finalRgba: [expect.any(Number), expect.any(Number), expect.any(Number), expect.any(Number)]
    });

    expect(await mcp.call('paint_dispatch', { id: 'history.undo' })).toEqual({ status: 'ok' });
    await mcp.call('paint_wait_settled');
    expect(await mcp.call('paint_document_hash')).toBe(baseline);

    expect(await mcp.call('paint_dispatch', { id: 'history.redo' })).toEqual({ status: 'ok' });
    await mcp.call('paint_wait_settled');
    expect(await mcp.call('paint_document_hash')).toBe(painted);

    const trace = await mcp.call<{ commands: unknown[] }>('paint_trace', {});
    expect(trace.commands).toEqual(expect.any(Array));
    await paint.assertNoUnexpectedErrors();
  } finally {
    await mcp.close();
  }
});

test('rejects an unauthenticated client and a tab from the wrong origin', async ({ baseURL }) => {
  if (!baseURL) {
    throw new Error('Playwright baseURL is required.');
  }

  const url = socketUrl(baseURL);
  const unauthenticated = await rejectedSocket(url);
  expect(unauthenticated.status).toBe(403);
  expect(unauthenticated.body).toMatch(/token|Origin/);

  const wrongOrigin = await rejectedSocket(url, 'https://evil.example');
  expect(wrongOrigin.status).toBe(403);
  expect(wrongOrigin.body).toMatch(/Origin/);
});

function socketUrl(baseURL: string) {
  const parsed = new URL(baseURL);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  parsed.pathname = paintDevtoolsSocketPath;
  parsed.search = '';
  parsed.hash = '';
  return parsed.href;
}

function rejectedSocket(url: string, origin?: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const ws = new WebSocket(url, { handshakeTimeout: 5_000, origin });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('Timed out waiting for the DevTools upgrade to be rejected.'));
    }, 5_000);
    ws.on('error', () => {
      // unexpected-response carries the HTTP status.
    });
    ws.on('unexpected-response', (_request, response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer | string) => {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      });
      response.on('end', () => {
        clearTimeout(timer);
        resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    ws.on('open', () => {
      clearTimeout(timer);
      ws.terminate();
      reject(new Error('DevTools upgrade opened.'));
    });
  });
}

function startDevtoolsMcp(url: string) {
  const child = spawn(process.execPath, [script, '--url', url], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    stdio: ['pipe', 'pipe', 'pipe']
  });
  const stderr: string[] = [];
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => stderr.push(chunk));
  const lines = createInterface({ input: child.stdout });
  let nextId = 0;
  const pending = new Map<number, (message: RpcResponse) => void>();

  lines.on('line', (line) => {
    const trimmed = line.trim();

    if (!trimmed) {
      return;
    }

    const message = JSON.parse(trimmed) as RpcResponse;
    const resolve = pending.get(message.id);

    if (resolve) {
      pending.delete(message.id);
      resolve(message);
    }
  });

  return { request, notify, call, close };

  function notify(method: string, params?: unknown) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) })}\n`);
  }

  function request<Result>(method: string, params?: unknown, timeoutMs = 60_000) {
    const id = ++nextId;
    const payload = { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) };

    return new Promise<Result>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(withStderr(`MCP ${method} timed out.`)));
      }, timeoutMs);
      pending.set(id, (message) => {
        clearTimeout(timer);

        if (message.error) {
          reject(new Error(withStderr(message.error.message)));
          return;
        }

        resolve(message.result as Result);
      });
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  async function call<Result>(name: string, args: Record<string, unknown> = {}, timeoutMs = 60_000) {
    const result = await request<{ content?: { text: string }[]; isError?: boolean }>(
      'tools/call', { name, arguments: args }, timeoutMs
    );
    const text = result.content?.[0]?.text ?? '';
    const value = JSON.parse(text) as Result;

    if (result.isError) {
      const message = value && typeof value === 'object' && 'error' in value
        ? String((value as { error: unknown }).error)
        : text;
      throw new Error(withStderr(message));
    }

    return value;
  }

  async function close() {
    lines.close();

    if (child.exitCode !== null || child.signalCode !== null) {
      return;
    }

    child.kill('SIGKILL');
    await new Promise((resolve) => child.once('exit', resolve));
  }

  function withStderr(message: string) {
    const log = stderr.join('').trim();
    return log ? `${message}\n${log}` : message;
  }
}

type RpcResponse = { id: number; result: unknown; error?: { message: string } };

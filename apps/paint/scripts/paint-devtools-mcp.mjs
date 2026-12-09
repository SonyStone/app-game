#!/usr/bin/env node
/**
 * Paint DevTools MCP server (stdio JSON-RPC).
 *
 * MCP clients must launch this file directly:
 *
 *   node apps/paint/scripts/paint-devtools-mcp.mjs
 *
 * `pnpm --filter @app-game/paint mcp:devtools` is for a human at a terminal.
 * pnpm writes its script banner to stdout, and that banner is not JSON-RPC, so
 * an MCP client that launches the pnpm script will fail to parse the stream.
 * This process writes protocol frames to stdout and every log line to stderr.
 *
 * Frames are newline-delimited JSON. Clients that send LSP Content-Length
 * headers get Content-Length responses. The dev server URL comes from `--url`
 * or `PAINT_DEVTOOLS_URL`, otherwise `http://127.0.0.1:3030`. The bridge token
 * is read on each connection from `os.tmpdir()/paint-devtools-<uid>/<port>.json`
 * when that file's url and live pid match, or from `PAINT_DEVTOOLS_TOKEN` when
 * that is set. The client connects from loopback
 * and sends the token as the `paint-devtools.<token>` subprotocol.
 */
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { startPaintDevtoolsMcp } from './paint-devtools/server.mjs';

if (isDirectRun()) {
  try {
    startPaintDevtoolsMcp({
      argv: process.argv.slice(2),
      env: process.env,
      input: process.stdin,
      output: process.stdout,
      error: process.stderr,
      exit: (code) => process.exit(code)
    });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}

function isDirectRun() {
  const entry = process.argv[1];

  if (!entry) {
    return false;
  }

  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

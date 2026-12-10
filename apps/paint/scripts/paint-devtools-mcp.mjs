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
 * headers get Content-Length responses. A frame over 64 MiB is an error
 * response and that frame is discarded; a Content-Length that is not a safe
 * integer stops the stream and is reported on stderr.
 *
 * The dev server URL comes from `--url` or `PAINT_DEVTOOLS_URL`, otherwise
 * discovery selects the single live server registered for the current Git worktree. `localhost`, `127.0.0.1`, and `[::1]` with the same
 * port are the same server. The bridge token and instance are read on each
 * connection from `os.tmpdir()/paint-devtools-<uid>/<port>.json` when that
 * file's loopback url and live pid match. `PAINT_DEVTOOLS_TOKEN` replaces the
 * token, but the file is still required for the instance. The client connects
 * from loopback and sends `paint-devtools.<token>` and
 * `paint-devtools-instance.<instance>`. A missing or stale credential file is
 * reported as a credential error, not as an unreachable dev server.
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

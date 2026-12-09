#!/usr/bin/env node
/**
 * Paint DevTools MCP server.
 *
 * Speaks JSON-RPC 2.0 on stdio so an agent can drive the live editor. Frames are
 * newline-delimited JSON. Clients that send LSP Content-Length headers get
 * Content-Length responses. The dev server URL comes from `--url` or
 * `PAINT_DEVTOOLS_URL`, otherwise `http://127.0.0.1:3030`.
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

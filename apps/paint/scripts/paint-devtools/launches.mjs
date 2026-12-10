import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { canonicalWorktreeRoot } from './credential.mjs';

/** Owns only sessions forked by this stdio connection, including sessions still starting at EOF. */
export function createOwnedLaunches() {
  const owned = new Map();
  let closed = false;
  return { launch, close, closeAll };

  async function launch({ url, headed, path }) {
    if (closed) {
      throw new Error('Paint MCP connection closed.');
    }

    const launchId = randomUUID();
    const script = url ? new URL('../paint-session.mjs', import.meta.url)
      : join(canonicalWorktreeRoot(), 'apps/paint/scripts/paint-session.mjs');
    const args = [...(url ? ['--url', url] : []), ...(headed ? ['--headed'] : []), ...(path ? ['--path', path] : [])];
    const child = fork(script, args, { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    const exited = once(child, 'exit').finally(() => owned.delete(launchId));
    owned.set(launchId, { child, exited });
    let diagnostics = '';
    child.stderr.setEncoding('utf8').on('data', text => { diagnostics = (diagnostics + text).slice(-4096); });
    const lines = createInterface({ input: child.stdout });
    try {
      const [line] = await Promise.race([
        once(lines, 'line', { signal: AbortSignal.timeout(150_000) }),
        exited.then(([code, signal]) => { throw new Error(diagnostics.trim() || `Paint session exited (${signal ?? code}).`); })
      ]);
      const report = JSON.parse(line);
      if (!report.ready || !report.sessionId) {
        throw new Error('Paint session did not publish a ready editor tab.');
      }
      return { launchId, ...report };
    } catch (error) {
      if (owned.has(launchId)) {
        await close(launchId);
      }
      throw error;
    } finally {
      lines.close();
    }
  }

  async function close(launchId) {
    const launch = owned.get(launchId);
    if (!launch) {
      throw new Error('Unknown owned Paint launch ID.');
    }
    if (launch.child.connected) {
      launch.child.disconnect();
    }
    await launch.exited;
    return { launchId, closed: true };
  }

  async function closeAll() {
    closed = true;
    await Promise.all([...owned.keys()].map(close));
  }
}

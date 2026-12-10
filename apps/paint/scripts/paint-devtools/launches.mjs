import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { createPaintBridge } from './bridgeClient.mjs';
import { readDevtoolsCredential } from './credential.mjs';
import { sessionStartupMs } from './limits.mjs';

/** Each stdio connection owns its Chrome children, including those still starting at EOF. */
export function createOwnedLaunches() {
  const owned = new Map();
  const issued = new Set();
  const ready = new Map();
  let closed = false;
  return { launch, close, closeAll, preferred: () => [...ready.values()].at(-1) };

  async function launch({ url, headed, path, cdp }, { signal, env = {}, instance } = {}) {
    signal?.throwIfAborted();
    // A lease on the authenticated Vite instance spans Chrome startup, use and teardown.
    const auth = url && readDevtoolsCredential(url, env);
    if (instance && auth.instance !== instance) {
      throw new Error('The selected Paint server restarted. Retry paint_launch.');
    }

    const lease = auth && createPaintBridge({ ...auth, launchLease: true });
    try {
      await lease?.open();
      signal?.throwIfAborted();
      if (closed) {
        throw new Error('Paint MCP connection closed.');
      }

      const launchId = randomUUID();
      const args = [...(url ? ['--url', auth.url] : []), ...(headed ? ['--headed'] : []),
        ...(path ? ['--path', path] : []), ...(cdp ? [] : ['--no-cdp'])];
      const child = fork(new URL('../paint-session.mjs', import.meta.url), args, { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
      const exited = once(child, 'exit').finally(() => {
        lease?.close();
        ready.delete(launchId);
        owned.delete(launchId);
      });
      owned.set(launchId, { child, exited });

      try {
        const report = await readReady(child, exited, signal);
        const selected = auth ?? readDevtoolsCredential(report.url);
        issued.add(launchId);
        ready.set(launchId, selected.instance);
        return { launchId, ...report };
      } catch (error) {
        if (owned.has(launchId)) {
          await close(launchId);
        }
        throw error;
      }
    } catch (error) {
      lease?.close();
      throw error;
    }
  }

  async function close(launchId) {
    const launch = owned.get(launchId);
    if (!launch) {
      if (issued.has(launchId)) {
        return { launchId, closed: true, alreadyExited: true };
      }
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

async function readReady(child, exited, signal) {
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', text => { diagnostics = (diagnostics + text).slice(-4096); });
  const lines = createInterface({ input: child.stdout });
  // The host enforces the startup budget. Allow time for its exit diagnostic and cleanup.
  const deadline = AbortSignal.timeout(sessionStartupMs + 15_000);
  try {
    const [line] = await Promise.race([
      once(lines, 'line', { signal: signal ? AbortSignal.any([deadline, signal]) : deadline }),
      exited.then(([code, signal]) => { throw new Error(diagnostics.trim() || `Paint session exited (${signal ?? code}).`); })
    ]);
    const report = JSON.parse(line);
    if (!report.ready || !report.sessionId) {
      throw new Error('Paint session did not publish a ready editor tab.');
    }
    return report;
  } finally {
    lines.close();
  }
}

import { createPaintBridge } from './bridgeClient.mjs';
import { canonicalWorktreeRoot, worktreeCredentials } from './credential.mjs';

/** Rechecks the private registry on each lookup. A successful authenticated upgrade confirms the instance. */
export function createBridgeDiscovery({ cwd, directory, env }) {
  const root = canonicalWorktreeRoot(cwd);
  const bridges = new Map();
  let closed = false;

  return { find, close };

  async function find() {
    if (closed) {
      throw new Error('Paint DevTools discovery closed.');
    }

    const credentials = worktreeCredentials(root, directory);
    const instances = new Set(credentials.map(({ instance }) => instance));
    for (const [instance, bridge] of bridges) {
      if (!instances.has(instance)) {
        bridge.close();
        bridges.delete(instance);
      }
    }

    const candidates = await Promise.all(credentials.map(async ({ url, token, instance }) => {
      let bridge = bridges.get(instance);
      if (!bridge) {
        bridge = createPaintBridge({ url, instance, token: env.PAINT_DEVTOOLS_TOKEN || token });
        bridges.set(instance, bridge);
      }

      try {
        await bridge.open();
        if (!closed) {
          return { url, bridge };
        }
        bridge.close();
      } catch {
        // A reused PID or port does not authenticate a stale instance.
      }
    }));

    const live = candidates.filter(Boolean);
    if (live.length > 1) {
      throw new Error(`Multiple Paint dev servers for ${root}: ${live.map(({ url }) => url).join(', ')}. Select one with --url or PAINT_DEVTOOLS_URL.`);
    }

    return live[0];
  }

  function close() {
    closed = true;
    for (const bridge of bridges.values()) {
      bridge.close();
    }
    bridges.clear();
  }
}

import { createPaintBridge } from './bridgeClient.mjs';
import { canonicalWorktreeRoot, sameDevtoolsOrigin, worktreeCredentials } from './credential.mjs';

/** Rechecks the private registry on each lookup. A successful authenticated upgrade confirms the instance. */
export function createBridgeDiscovery({ cwd, directory, warn }) {
  const root = canonicalWorktreeRoot(cwd);
  const bridges = new Map();
  let closed = false;

  return { find, close };

  async function find({ url, preferred } = {}) {
    if (closed) {
      throw new Error('Paint DevTools discovery closed.');
    }

    const credentials = worktreeCredentials(root, directory, warn);
    const instances = new Set(credentials.map(({ instance }) => instance));
    for (const [instance, bridge] of bridges) {
      if (!instances.has(instance)) {
        bridge.close();
        bridges.delete(instance);
      }
    }

    const selected = url ? credentials.filter(entry => sameDevtoolsOrigin(new URL(entry.url), new URL(url))) : credentials;
    const candidates = await Promise.all(selected.map(async ({ url, token, instance }) => {
      let bridge = bridges.get(instance);
      if (!bridge) {
        bridge = createPaintBridge({ url, instance, token });
        bridges.set(instance, bridge);
      }

      try {
        await bridge.open();
        if (!closed) {
          return { url, instance, bridge };
        }
        bridge.close();
      } catch {
        // A reused PID or port does not authenticate a stale instance.
      }
    }));

    const live = candidates.filter(Boolean);
    if (url && !live.length) {
      throw new Error(`No live Paint dev server registered at ${url} for ${root}.`);
    }

    const owned = live.find(candidate => candidate.instance === preferred);
    if (owned) {
      return owned;
    }

    if (live.length > 1) {
      throw new Error(`Multiple Paint dev servers for ${root}: ${live.map(({ url }) => url).join(', ')}. Restart the MCP with --url or call paint_launch with {url} to select one.`);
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

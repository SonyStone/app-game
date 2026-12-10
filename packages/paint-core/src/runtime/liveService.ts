import { attempt } from '../asyncResult';
import { applyLiveState, listLiveTiles, readLiveTiles } from '../liveDrawing';
import type { Command } from './context';
import { dirtyDocumentLayers } from './receiptDocument';
import { requireStore } from './storageService';
import { publishCommit } from './drawingState';
import { syncBlending } from './viewportService';
import type { RuntimeState } from './runtimeState';

export async function list(runtime: RuntimeState, command: Command<'live-list'>) {
  const { document, post } = runtime;
  const liveState = runtime.live;
  const result = await attempt(async () => {
    // While a folder is active, a viewer sees the topmost layer active.
    const listed = listLiveTiles(
      {
        layers: document.layers,
        nodes: document.nodes,
        activeId: document.activeLayer?.id ?? document.layers.at(-1)!.id,
        linearBlending: document.linearBlending()
      },
      command.region,
      requireStore(runtime).capture,
      command.limit
    );
    liveState.liveVersions = listed.versions;
    return listed.listing;
  });
  post({
    type: 'live-listed',
    requestId: command.requestId,
    result: result.ok ? result : { ok: false, error: result.error.message }
  });
}

export async function read(runtime: RuntimeState, command: Command<'live-read'>) {
  const { post } = runtime;
  const liveState = runtime.live;
  const result = await attempt(() => readLiveTiles(liveState.liveVersions, command.versions, requireStore(runtime).read));
  post({
    type: 'live-tiles',
    requestId: command.requestId,
    result: result.ok ? result : { ok: false, error: result.error.message }
  });
}

export function apply(runtime: RuntimeState, command: Command<'live-apply'>) {
  const { document, transactions } = runtime;
  return transactions.run('live', async (op) => {
    await transactions.interrupt('live-apply');
    const before = document.nodes;
    const applied = await applyLiveState(before, command.state);
    document.replace(applied.layers, command.state.activeId, command.state.linearBlending, document.psdIdentity());
    op.complete('committed', dirtyDocumentLayers(before, document.nodes, applied.changes));
    publishCommit(runtime);
    syncBlending(runtime);
    const { renderer, lost } = runtime.frame;
    if (renderer && !lost) {
      for (const id of applied.removed) {
        renderer.releaseLayer(id);
      }
      renderer.restore(applied.changes, document.layers);
      await renderer.prepareOverview(document.layers);
    }
  });
}

import { attempt } from '../asyncResult';
import { applyLiveState, listLiveTiles, readLiveTiles } from '../liveDrawing';
import type { Command } from './context';
import { dirtyDocumentLayers } from './receiptDocument';
import { publishCommit } from './drawingState';
import { requireStore, type RuntimeState } from './runtimeState';

/** Lists current document planes and pins the tile versions a live peer can request. */
export async function list(runtime: Pick<RuntimeState, 'document' | 'live' | 'post' | 'save'>, command: Command<'live-list'>) {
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

/** Reads a version advertised to a live peer even after the local document has changed. */
export async function read(runtime: Pick<RuntimeState, 'live' | 'post' | 'save'>, command: Command<'live-read'>) {
  const { post } = runtime;
  const liveState = runtime.live;
  const result = await attempt(() => readLiveTiles(liveState.liveVersions, command.versions, requireStore(runtime).read));
  post({
    type: 'live-tiles',
    requestId: command.requestId,
    result: result.ok ? result : { ok: false, error: result.error.message }
  });
}

/** Installs a live update and settles it as a document commit before preparing the overview. */
export function apply(runtime: Pick<RuntimeState, 'document' | 'emit' | 'frame' | 'transactions'>, command: Command<'live-apply'>) {
  const { document, transactions } = runtime;
  return transactions.run('live', async (op) => {
    await transactions.interrupt('live-apply');
    const before = document.nodes;
    const applied = await applyLiveState(before, command.state);
    document.replace(applied.layers, command.state.activeId, command.state.linearBlending, document.psdIdentity());
    op.complete('committed', dirtyDocumentLayers(before, document.nodes, applied.changes));
    publishCommit(runtime);
    runtime.emit({ blendingChanged: true });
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

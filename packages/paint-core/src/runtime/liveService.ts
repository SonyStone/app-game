import { attempt } from '../asyncResult';
import { applyLiveState, listLiveTiles, readLiveTiles } from '../liveDrawing';
import type { TileData } from '../tilePixels';
import type { Command, RuntimeContext } from './context';
import { dirtyDocumentLayers } from './receiptDocument';
import type { createStorageService } from './storageService';
import type { createViewportService } from './viewportService';

type LiveDependencies = {
  storage: Pick<ReturnType<typeof createStorageService>, 'requireStore' | 'changed'>;
  viewport: Pick<ReturnType<typeof createViewportService>, 'renderer' | 'lost' | 'syncBlending'>;
};

/** Lists, reads and applies live document versions through the ordered runtime. */
export function createLiveService(
  { document, post, transactions }: RuntimeContext,
  { storage, viewport }: LiveDependencies
) {
  /** Tile versions from the latest listing, scoped to this connection. */
  let liveVersions = new Map<string, TileData>();

  return { list, read, apply };

  async function list(command: Command<'live-list'>) {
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
        storage.requireStore().capture,
        command.limit
      );
      liveVersions = listed.versions;
      return listed.listing;
    });
    post({
      type: 'live-listed',
      requestId: command.requestId,
      result: result.ok ? result : { ok: false, error: result.error.message }
    });
  }

  async function read(command: Command<'live-read'>) {
    const result = await attempt(() => readLiveTiles(liveVersions, command.versions, storage.requireStore().read));
    post({
      type: 'live-tiles',
      requestId: command.requestId,
      result: result.ok ? result : { ok: false, error: result.error.message }
    });
  }

  function apply(command: Command<'live-apply'>) {
    return transactions.run('live', async (op) => {
      await transactions.interrupt('live-apply');
      const before = document.nodes;
      const applied = await applyLiveState(before, command.state);
      document.replace(applied.layers, command.state.activeId, command.state.linearBlending, document.psdIdentity());
      op.complete('committed', dirtyDocumentLayers(before, document.nodes, applied.changes));
      storage.changed();
      viewport.syncBlending();
      const { renderer, lost } = viewport;
      if (renderer && !lost) {
        for (const id of applied.removed) {
          renderer.releaseLayer(id);
        }
        renderer.restore(applied.changes, document.layers);
        await renderer.prepareOverview(document.layers);
      }
    });
  }
}

import { createLayerThumbnailer, type LayerThumbnailsUpdate } from '../layerThumbnails';
import type { DocumentObserver } from './contracts';

declare module '../protocol' {
  interface ObserverCommands {
    'layer-thumbnails': { size?: number };
  }
  interface ObserverEvents {
    'layer-thumbnails': LayerThumbnailsUpdate;
  }
}

/** Produces layer and mask images between strokes while an editor requests them. */
export const layerThumbnailObserver = {
  id: 'layer-thumbnails',
  open({ document, storage, idle, post, onError, clock }) {
    const thumbnails = createLayerThumbnailer({
      clock,
      layers: () => document.layers,
      masks: () => document.nodes.flatMap((node) => (node.mask ? [node.mask] : [])),
      read: (data) => storage().read(data),
      storage: {
        read: (key) => storage().overviews.read(key),
        write: (key, pixels) => storage().overviews.write(key, pixels)
      },
      idle,
      post: (update) => post({ type: 'layer-thumbnails', ...update }),
      onError
    });

    return {
      changed: thumbnails.changed,
      whenIdle: thumbnails.whenIdle,
      dispose: thumbnails.dispose,
      receive(command) {
        if (command.type === 'layer-thumbnails') {
          thumbnails.resize(command.size);
        }
      }
    };
  }
} satisfies DocumentObserver;

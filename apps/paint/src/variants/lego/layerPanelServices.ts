import type { PaintSession } from '../../features/session';

/** Document commands and optional images used by the LEGO layer controls. */
export function layerPanelServices(
  session: Pick<PaintSession, 'engine' | 'ready' | 'edit'> & {
    layerThumbnails?: {
      want: (cssSize?: number) => () => void;
      thumbnail: (id: string) => { src: string } | undefined;
    };
  }
) {
  return {
    wantThumbnails: session.layerThumbnails?.want ?? (() => () => {}),
    thumbnail: (id: string) => session.layerThumbnails?.thumbnail(id)?.src,
    state: session.engine.state,
    ready: session.ready,
    action: (action: Extract<Parameters<PaintSession['edit']>[0], { type: 'layer' }>['action']) =>
      session.edit({ type: 'layer', action }),
    /** Whether the red overlay shows and whether painting a mask reveals or hides; see `maskView`. */
    maskView: session.engine.maskView,
    /** Changes how masks are painted: the red overlay, or Reveal and Hide. */
    maskCommand: (command: Extract<Parameters<PaintSession['edit']>[0], { type: 'mask-overlay' | 'mask-paint' }>) =>
      session.edit(command),
    blending: (linear: boolean) => session.edit({ type: 'blending', linear })
  };
}

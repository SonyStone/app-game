import type { ShortcutBinding } from '../../features/operators';

/** The keys of the LEGO studio beside those every Paint interface shares; others give some of them another meaning. */
export const legoKeymap: readonly ShortcutBinding[] = [
  // As in Photoshop: the brushes before and after, and the lock of transparent pixels.
  { match: ({ plain, key }) => plain && key === ',', operator: 'brush.step', params: { by: -1 } },
  { match: ({ plain, key }) => plain && key === '.', operator: 'brush.step', params: { by: 1 } },
  {
    match: ({ plain, event, key }) => plain && !event.repeat && key === '/',
    operator: 'layer.toggleAlphaLock',
    preventDefault: true,
    requireEnabled: true
  },
  // As in Krita.
  { match: ({ plain, event, key }) => plain && !event.repeat && key === 'm', operator: 'camera.toggleMirror' }
];

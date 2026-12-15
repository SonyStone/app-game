import { Thumbnail, type Routes } from '@app-game/app-router';
import { lazy } from 'solid-js';
import { referencePath } from './paths';

/** The UI reference: the searchable grid of features at its root and a page per feature under it. */
export const uiReferenceRoutes = {
  path: referencePath,
  name: 'UI Reference',
  Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
  children: [
    { path: '/', component: lazy(() => import('./GalleryPage')) },
    { path: '/:slug', component: lazy(() => import('./FeaturePage')) }
  ]
} satisfies Routes;

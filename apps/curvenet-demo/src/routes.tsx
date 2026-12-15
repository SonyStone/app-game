import { Thumbnail, type Routes } from '@app-game/app-router';
import { lazy } from 'solid-js';

/** The demo inside the app-game hub, at /curvenet. */
export const curvenetRoutes = {
  path: '/curvenet',
  name: 'Curvenet',
  Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
  component: lazy(() => import('./App'))
} satisfies Routes;

/** The demo on its own dev server, at the root. */
export const standaloneCurvenetRoutes = {
  path: '/',
  component: lazy(() => import('./App'))
} satisfies Routes;

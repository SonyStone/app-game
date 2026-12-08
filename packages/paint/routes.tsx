import { Thumbnail, type FolderGroups, type Routes } from '@app-game/app-router';
import multitouchThumbnail from '@app-game/hammer-examples/thumbnail.png';
import { nativeShell } from '@app-game/paint/native-shell';
import { featureDemos, paintVariants, type PaintVariant } from '@app-game/paint-lab/variants';
import { Ripple } from '@app-game/ui-components/ripple';

import { For, lazy } from 'solid-js';
import texturesViewThumbnail from './thumbnail/chrome_2024-06-13_07-04-13.png?url';

export const rendererRoutes: Routes[] = [];

/** Complete Paint programs that share one drawing session and differ in UI; see `paintVariants`. */
export const variantRoutes: Routes[] = paintVariants.map((variant) => variantRoute(variant, 'Paint'));

/** One Paint feature each, on a drawing of its own; see `featureDemos`. */
export const demoRoutes: Routes[] = featureDemos.map((demo) => variantRoute(demo, 'Demo'));

/** Paint's UI parts side by side in their variants and states, to compare and star; see `ComponentCanvas`. */
export const componentCanvasRoutes: Routes[] = [
  {
    path: '/lego/parts',
    name: 'Paint · LEGO parts',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() =>
      import('@app-game/paint/lego-parts').then(({ PartsShowcase }) => ({ default: PartsShowcase }))
    )
  },
  {
    path: '/components',
    name: 'Paint · Component canvas',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() =>
      import('@app-game/paint-lab/component-canvas').then(({ ComponentCanvas }) => ({ default: ComponentCanvas }))
    )
  }
];

export const pointerEventsRoutes: Routes[] = [
  {
    path: '/hammer-multitouch',
    name: 'Hammer Multitouch',
    Preview: (props) => <Thumbnail href={props.path} thumbnail={multitouchThumbnail} name={props.name} />,
    component: lazy(() => import('@app-game/hammer-examples/multitouch'))
  },
  {
    path: '/input-visualizer',
    name: 'Input Visualizer (Keyboard & Mouse)',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() => import('./input-visualizer/input-visualizer'))
  },
  {
    path: '/safe-triangle',
    name: 'Safe Triangle Menu (aim guard)',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() => import('./safe-triangle-menu/safe-triangle-menu'))
  },
  {
    path: '/shortcut-settings',
    name: 'Shortcut Settings',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() => import('./input-visualizer/shortcut-settings'))
  }
];

export const brushEngineRoutes: Routes[] = [
  {
    path: '/brush-example',
    name: 'Brush Example',
    Preview: (props) => <Thumbnail href={props.path} thumbnail={texturesViewThumbnail} name={props.name} />,
    component: lazy(() => import('./brush-example/brush-example'))
  },
  {
    path: '/paint',
    name: 'Paint',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() => import('./paint-1/paint-page'))
  }
];

export const restRoutes: Routes[] = [
  {
    path: '/ogl-paint-full-screen',
    name: 'OGL paint full screen canvas',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() => import('./paint-ogl-1/paint-2'))
  },
  {
    path: '/lasso-select-example',
    name: 'Lasso Select Example',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() => import('./lasso-select-example/lasso-select-example'))
  },
  {
    path: '/offscreen-canvas-support-check',
    name: 'Offscreen Canvas Support Check',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() => import('./offscreen-canvas-support-check'))
  },
  {
    path: '/can-i-use',
    name: '"Can I Use"',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() => import('./can-i-use/can-i-use'))
  },
  {
    path: '/canvas-paint',
    name: 'Paint on WebGL Canvas',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() => import('./canvas-paint/canvas-paint'))
  },
  {
    path: '/canvas-paint-step-by-step-1',
    name: 'Paint on WebGL Canvas Step by Step #1',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() => import('./canvas-paint/canvas-paint-step-by-step-1'))
  },
  {
    path: '/canvas-paint-step-by-step-2',
    name: 'Paint on WebGL Canvas Step by Step #2',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() => import('./canvas-paint/canvas-paint-step-by-step-2'))
  },
  {
    path: '/offscreen-canvas-paint',
    name: 'Paint on WebGL OffscreenCanvas',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() => import('./offscreen-canvas-paint/offscreen-canvas-paint'))
  },
  {
    path: '/layers-prototype',
    name: 'Paint · Layers prototype',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() =>
      import('@app-game/paint-lab/layers-prototype').then(({ LayersPrototype }) => ({ default: LayersPrototype }))
    )
  },
  {
    path: '/tile-cluster',
    name: 'Paint · Tile cluster mockup',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() =>
      import('@app-game/paint-lab/tile-cluster-mockup').then(({ TileClusterMockup }) => ({ default: TileClusterMockup }))
    )
  },
  {
    path: '/puck-gallery',
    name: 'Paint · Puck gallery',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() => import('@app-game/paint-lab/puck-gallery').then(({ PuckGallery }) => ({ default: PuckGallery })))
  },
  {
    path: '/trigonometry',
    name: 'Trigonometry Example',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() => import('./trigonometry'))
  },
  {
    path: '/tile-based-canvas',
    name: 'Tile Based Canvas',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() => import('./tile-based-canvas'))
  },
  {
    path: '/webgl-whiteboard',
    name: 'Webgl Whiteboard',
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() => import('./webgl-whiteboard'))
  }
];

/** The Paint folder's pages: whole Paint programs first, then the parts and experiments they are built from. */
export const paintFolderGroups: FolderGroups = [
  { title: 'Variants', description: 'one drawing, different UIs', routes: variantRoutes },
  { title: 'Component canvas', description: 'UI parts side by side, to choose', routes: componentCanvasRoutes },
  { title: 'Feature demos', description: 'one feature each, on its own drawing', routes: demoRoutes },
  { title: 'Renderer', description: 'the WebGL wrapper', routes: rendererRoutes },
  { title: 'Brush engine', description: 'brushes, colours, sizes, strokes', routes: brushEngineRoutes },
  { title: 'Pointer events', description: 'mouse, touch and stylus input', routes: pointerEventsRoutes },
  { title: 'Other', description: 'undo, saving and experiments', routes: restRoutes }
];

export const paintRoutes: Routes = {
  path: '/paint',
  Preview: (props) => (
    <a
      class="rounded-2 relative flex aspect-square w-full flex-col place-content-center place-items-center gap-1.5 overflow-hidden bg-slate-200 p-2 px-4"
      href={props.path}
    >
      <h2 class="text-4xl">Paint App</h2>
      <span class="text-center text-sm">Parts on plates over the drawing, rearranged in edit mode</span>
      <div class="absolute -end-2 bottom-1">
        <span class="text-4rem leading-6">🎨</span>
      </div>
      <Ripple class="text-slate/20" />
    </a>
  ),
  children: [
    {
      path: '/',
      component: variantRoutes.find((route) => route.path === '/lego')!.component
    },
    {
      path: '/variants',
      component: PaintVariants
    },
    ...variantRoutes,
    ...componentCanvasRoutes,
    ...demoRoutes,
    ...brushEngineRoutes,
    ...restRoutes,
    ...pointerEventsRoutes
  ]
};

/**
 * The route of a Paint variant or feature demo at `/<id>`, named `<prefix> · <name>`. It links back to the Paint
 * experiments, except in the Android shell app, which opens one variant as an app of its own.
 */
function variantRoute(variant: PaintVariant, prefix: string): Routes {
  const experimentsHref = nativeShell() ? undefined : '/paint/variants';
  return {
    path: `/${variant.id}`,
    name: `${prefix} · ${variant.name}`,
    Preview: (props) => <Thumbnail href={props.path} name={props.name} />,
    component: lazy(() =>
      variant.load().then((Variant) => ({ default: () => <Variant experimentsHref={experimentsHref} /> }))
    )
  };
}

/** The remaining interfaces and experiments, linked from each embedded studio's Exit button. */
function PaintVariants() {
  return (
    <main style={{ padding: '24px', font: '14px/1.5 system-ui, sans-serif' }}>
      <h1>Paint variants and experiments</h1>
      <For each={paintFolderGroups}>
        {(group) => (
          <section>
            <h2>{group.title}</h2>
            <ul>
              <For each={group.routes}>
                {(route) => (
                  <li>
                    <a href={`/paint${route.path}`}>{route.name}</a>
                  </li>
                )}
              </For>
            </ul>
          </section>
        )}
      </For>
    </main>
  );
}

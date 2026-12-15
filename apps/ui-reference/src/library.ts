import type { JSX } from '@solidjs/web';
import { lazy, type Component } from 'solid-js';
import type { Feature } from './feature';
import type { FrameTiming } from './story/story';

// Vite resolves these at build time; they come first because `library` reads them as the module loads.
const demos = import.meta.glob<{ default: Component<DemoProps> }>('../features/*/Demo.tsx');
const articles = import.meta.glob<{ default: (props: { components?: Record<string, unknown> }) => JSX.Element }>(
  '../features/*/README.md',
  { query: '?markdown' }
);
const readmes = import.meta.glob<string>('../features/*/README.md', { query: '?raw', import: 'default' });
const sourceFiles = import.meta.glob<string>(
  ['../features/*/*.ts', '../features/*/*.tsx', '../features/*/*.css', '!../features/*/feature.ts'],
  {
    query: '?raw',
    import: 'default'
  }
);
const storyboards = import.meta.glob<Storyboard>('../features/*/storyboard/frames.json', {
  eager: true,
  import: 'default'
});
const storyboardImages = import.meta.glob<string>('../features/*/storyboard/*.png', {
  eager: true,
  query: '?url',
  import: 'default'
});

/**
 * Every feature of the reference, read from `features/<slug>/`, sorted by title. The descriptions load with the
 * page; demos, articles and sources load when a page shows them.
 */
export const library: readonly LibraryEntry[] = Object.entries(
  import.meta.glob<Feature>('../features/*/feature.ts', { eager: true, import: 'default' })
)
  .map(([path, feature]) => {
    const slug = path.split('/').at(-2)!;
    const folder = `../features/${slug}/`;
    return {
      slug,
      feature,
      Demo: lazy(demos[`${folder}Demo.tsx`]!),
      Article: articles[`${folder}README.md`] && lazy(articles[`${folder}README.md`]!),
      readme: () => readmes[`${folder}README.md`]?.() ?? Promise.resolve(''),
      sources: () => loadSources(folder),
      storyboard: storyboards[`${folder}storyboard/frames.json`]
    };
  })
  .sort((a, b) => a.feature.title.localeCompare(b.feature.title));

/** What a demo receives: the id of the variant to show, if the feature has variants; the first without one. */
export type DemoProps = { variant?: string };

/** A feature with what the reference shows of it. */
export type LibraryEntry = {
  /** The folder name, which is also the feature's address, `/ui-reference/<slug>`. */
  slug: string;
  feature: Feature;
  Demo: Component<DemoProps>;
  Article?: Component<{ components?: Record<string, unknown> }>;
  /** The article's markdown source. */
  readme: () => Promise<string>;
  /** The folder's TypeScript and CSS files other than `feature.ts`, as text, by file name. */
  sources: () => Promise<{ name: string; text: string }[]>;
  /** The storyboard's captions and picture files, once `pnpm storyboards` has made them. */
  storyboard?: Storyboard;
};

/** What `scripts/storyboards.mjs` writes to `features/<slug>/storyboard/frames.json`. */
export type Storyboard = { frames: ({ caption: string; image: string } & Partial<FrameTiming>)[] };

/** The entry for `slug`, if there is one. */
export function entryOf(slug: string) {
  return library.find((entry) => entry.slug === slug);
}

/** The URL of a storyboard picture of `slug` by its file name. */
export function storyboardImage(slug: string, image: string) {
  return storyboardImages[`../features/${slug}/storyboard/${image}`];
}

async function loadSources(folder: string) {
  const files = Object.entries(sourceFiles).filter(([path]) => path.startsWith(folder) && !path.endsWith('.test.ts'));
  const loaded = await Promise.all(
    files.map(async ([path, load]) => ({ name: path.slice(folder.length), text: await load() }))
  );
  // The headless implementation first, the demo that dresses it and its styles last.
  const rank = (name: string) => (name.startsWith('Demo.') ? (name.endsWith('.css') ? 2 : 1) : 0);
  return loaded.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
}

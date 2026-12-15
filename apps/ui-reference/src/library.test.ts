import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { describeEasing } from './easings';
import { entryOf, library, type LibraryEntry } from './library';
import { isTagName } from './tags';

const features = resolve(import.meta.dirname, '../features');
const root = resolve(import.meta.dirname, '../../..');

describe('the library', () => {
  it('has every feature folder complete: a description, an article and a demo', () => {
    expect(library.length).toBeGreaterThan(0);
    for (const { slug } of library) {
      for (const file of ['feature.ts', 'README.md', 'Demo.tsx']) {
        expect(existsSync(resolve(features, slug, file)), `${slug}/${file}`).toBe(true);
      }
    }
  });

  it('links related features that exist, never the feature itself', () => {
    for (const { slug, feature } of library) {
      for (const related of feature.related) {
        expect(entryOf(related.slug), `${slug} → ${related.slug}`).toBeDefined();
        expect(related.slug).not.toBe(slug);
      }
    }
  });

  it('uses only vocabulary tags, each once', () => {
    for (const { slug, feature } of library) {
      expect(
        feature.tags.filter((tag) => !isTagName(tag)),
        slug
      ).toEqual([]);
      expect(new Set(feature.tags).size, slug).toBe(feature.tags.length);
    }
  });

  it('points implementations at files that exist in the workspace', () => {
    for (const { slug, feature } of library) {
      for (const { path } of feature.implementations) {
        expect(existsSync(resolve(root, path)), `${slug}: ${path}`).toBe(true);
      }
    }
  });

  it('has a storyboard picture for every frame it lists', () => {
    for (const { slug, storyboard } of library) {
      for (const frame of storyboard?.frames ?? []) {
        expect(existsSync(resolve(features, slug, 'storyboard', frame.image)), `${slug}: ${frame.image}`).toBe(true);
      }
    }
  });

  it('names only parts its demo marks with data-part', () => {
    for (const entry of library) {
      const text = codeOf(entry, ['.ts', '.tsx']);
      for (const { part } of entry.feature.parts) {
        expect(
          ['"', "'", '`'].some((quote) => text.includes(quote + part)),
          `${entry.slug}: part "${part}"`
        ).toBe(true);
      }
    }
  });

  it('lists motion values the demo or its implementations use', () => {
    for (const entry of library) {
      const text = compact(codeOf(entry, ['.ts', '.tsx', '.css'], true));
      for (const motion of entry.feature.motion) {
        const label = `${entry.slug}: ${motion.part} on ${motion.when}`;
        expect(text, `${label}, ${motion.durationMs} ms`).toContain(String(motion.durationMs));
        const { value } = describeEasing(motion.easing);
        if (value.includes('(')) {
          expect(text, `${label}, ${value}`).toContain(compact(value));
        }
      }
    }
  });
});

/** The text of the feature folder's files with these extensions, and of its implementations' files if asked. */
function codeOf(entry: LibraryEntry, extensions: readonly string[], withImplementations = false) {
  const folder = resolve(features, entry.slug);
  const paths = readdirSync(folder)
    .filter((name) => name !== 'feature.ts' && extensions.some((extension) => name.endsWith(extension)))
    .map((name) => resolve(folder, name));
  if (withImplementations) {
    paths.push(...entry.feature.implementations.map(({ path }) => resolve(root, path)));
  }

  return paths
    .filter((path) => statSync(path).isFile())
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n');
}

/** `text` with runs of white space as one space and none inside brackets, so a curve written over lines still matches. */
function compact(text: string) {
  return text.replace(/\s+/g, ' ').replace(/\(\s/g, '(').replace(/\s\)/g, ')');
}

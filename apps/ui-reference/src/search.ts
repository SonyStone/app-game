import type { Feature } from './feature';
import { isTagName } from './tags';

/**
 * One condition of a search: a vocabulary tag the feature must carry, or words that must occur in its title, aliases,
 * misnomers or summary. `negated` turns it into a condition the feature must fail, written `-tag` or `-words`.
 */
export type SearchTerm = { kind: 'tag' | 'text'; value: string; negated: boolean };

/**
 * Reads a query as derpibooru writes one: comma-separated terms, all of which must hold, each negated by a leading
 * `-`. A term that is a vocabulary tag filters by tag; anything else is matched as words, case-insensitively.
 */
export function parseQuery(query: string): SearchTerm[] {
  return query
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const negated = part.startsWith('-') && part.length > 1;
      const value = (negated ? part.slice(1) : part).trim().toLowerCase();
      return { kind: isTagName(value) ? 'tag' : 'text', value, negated };
    });
}

/** Writes terms back as a query that `parseQuery` reads into the same terms. */
export function formatQuery(terms: readonly SearchTerm[]) {
  return terms.map((term) => (term.negated ? '-' : '') + term.value).join(', ');
}

/** Whether `feature` satisfies every term. */
export function matchesQuery(feature: Feature, terms: readonly SearchTerm[]) {
  return terms.every((term) => matchesTerm(feature, term) !== term.negated);
}

function matchesTerm(feature: Feature, term: SearchTerm) {
  if (term.kind === 'tag') {
    return feature.tags.includes(term.value as Feature['tags'][number]);
  }

  const haystack = searchableText(feature);
  return term.value.split(/\s+/).every((word) => haystack.includes(word));
}

/** Everything a text term is matched against, lower-cased. */
function searchableText(feature: Feature) {
  return [feature.title, feature.summary, ...feature.aliases.map((alias) => alias.name), ...feature.misnomers]
    .join('\n')
    .toLowerCase();
}

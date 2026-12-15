import { describe, expect, it } from 'vitest';
import { defineFeature } from './feature';
import { formatQuery, matchesQuery, parseQuery } from './search';

const drawer = defineFeature({
  title: 'Reveal side menu',
  summary: 'The page steps back into a card.',
  aliases: [{ name: 'Push menu' }],
  misnomers: ['экран уменьшается, а за ним меню'],
  tags: ['navigation', 'input:pen'],
  parts: [],
  motion: [],
  pitfalls: [],
  related: [],
  sources: [],
  implementations: []
});

describe('parseQuery', () => {
  it('reads comma-separated terms, vocabulary tags as tags and the rest as words', () => {
    expect(parseQuery('input:pen, Push Menu ,')).toEqual([
      { kind: 'tag', value: 'input:pen', negated: false },
      { kind: 'text', value: 'push menu', negated: false }
    ]);
  });

  it('negates a term with a leading minus, but reads a lone minus as a word', () => {
    expect(parseQuery('-overlay, -')).toEqual([
      { kind: 'tag', value: 'overlay', negated: true },
      { kind: 'text', value: '-', negated: false }
    ]);
  });

  it('writes terms back into a query that reads the same', () => {
    const terms = parseQuery('-overlay, push menu, input:pen');
    expect(parseQuery(formatQuery(terms))).toEqual(terms);
  });
});

describe('matchesQuery', () => {
  it('requires every term: tags, and all words of a text term anywhere in names and descriptions', () => {
    expect(matchesQuery(drawer, parseQuery('navigation, menu push'))).toBe(true);
    expect(matchesQuery(drawer, parseQuery('navigation, overlay'))).toBe(false);
  });

  it('finds a feature by how people describe it, in any language', () => {
    expect(matchesQuery(drawer, parseQuery('экран уменьшается'))).toBe(true);
  });

  it('excludes features that satisfy a negated term', () => {
    expect(matchesQuery(drawer, parseQuery('-input:pen'))).toBe(false);
    expect(matchesQuery(drawer, parseQuery('-overlay'))).toBe(true);
  });
});

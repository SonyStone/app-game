import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('only accesses localStorage from the settings store', () => {
  const source = fileURLToPath(new URL('../../', import.meta.url));
  const violations = readdirSync(source, { recursive: true, encoding: 'utf8' })
    .filter((name) => usesRawLocalStorage(name, () => readFileSync(join(source, name), 'utf8')));

  expect(violations.sort()).toEqual([]);
});

it.each([
  ['features/example.ts', 'localStorage.getItem(key)'],
  ['features/example.tsx', 'globalThis.localStorage.getItem(key)'],
  ['features/example.mts', 'window.localStorage.getItem(key)'],
  ['features/example.cts', 'window["localStorage"].getItem(key)'],
  ['features/example.js', "globalThis['localStorage'].getItem(key)"],
  ['features/example.jsx', "window['local' + 'Storage'].getItem(key)"],
  ['features/example.ts', "globalThis[local + 'Storage'].getItem(key)"],
  [join('shared', 'settings', 'example.ts'), "globalThis[`local` + 'Storage'].getItem(key)"]
])('flags raw storage access in %s (%s)', (name, code) => {
  expect(usesRawLocalStorage(name, () => code)).toBe(true);
});

it.each([
  join('shared', 'settings', 'settingsStore.ts'),
  'features/example.test.mts',
  'features/example.test.jsx',
  'features/example.spec.tsx',
  'features/example.json'
])('excludes %s from the source check', (name) => {
  expect(usesRawLocalStorage(name, () => 'localStorage.getItem(key)')).toBe(false);
});

function usesRawLocalStorage(name: string, readSource: () => string): boolean {
  const extension = /\.(?:[mc]?ts|tsx|jsx?)$/;
  if (!extension.test(name) || /\.(?:test|spec)$/.test(name.replace(extension, '')) ||
    name === join('shared', 'settings', 'settingsStore.ts')) {
    return false;
  }

  const source = readSource();
  return /\blocalStorage\b/.test(source) || /\blocal['"`]?\s*\+\s*(['"`])Storage\1/.test(source);
}

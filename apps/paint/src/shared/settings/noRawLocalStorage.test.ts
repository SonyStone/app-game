import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('only accesses localStorage from the settings store', () => {
  const source = fileURLToPath(new URL('../../', import.meta.url));
  const settingsPrefix = join('shared', 'settings') + sep;
  const violations = readdirSync(source, { recursive: true, encoding: 'utf8' }).filter((name) => {
    const inSettings = name.startsWith(settingsPrefix);
    return (
      /\.tsx?$/.test(name) &&
      !/\.test\.tsx?$/.test(name) &&
      !inSettings &&
      readFileSync(join(source, name), 'utf8').includes('localStorage')
    );
  });

  expect(violations.sort()).toEqual([]);
});

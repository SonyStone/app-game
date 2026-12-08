import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from './support/fixtures';

test('the E2E suite waits for observable editor state', async () => {
  const root = fileURLToPath(new URL('./', import.meta.url));
  const files = await readdir(root, { recursive: true });
  const forbidden = ['waitFor', 'Timeout'].join('');
  const matches = await Promise.all(
    files
      .filter((name) => /\.[cm]?[jt]sx?$/.test(name))
      .map(async (file) => ((await readFile(join(root, file), 'utf8')).includes(forbidden) ? file : null))
  );
  expect(matches.filter(Boolean)).toEqual([]);
});

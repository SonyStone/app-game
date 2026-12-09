import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

it('depends only on TypeGPU and local modules at runtime', () => {
  const src = fileURLToPath(new URL('.', import.meta.url));
  for (const name of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(name)) {
      continue;
    }

    const file = resolve(src, name);
    const source = readFileSync(file, 'utf8');
    const isTest = /\.test\.tsx?$/.test(name);
    for (const { fileName: specifier } of ts.preProcessFile(source, true, true).importedFiles) {
      if (specifier.startsWith('.')) {
        expect(resolve(dirname(file), specifier).startsWith(src), `${name}: ${specifier}`).toBe(true);
      } else if (isTest && specifier.startsWith('node:')) {
        continue;
      } else {
        const packageName = specifier.split('/')[0];
        expect(isTest ? ['typegpu', 'typescript', 'vitest'] : ['typegpu'], `${name}: ${specifier}`).toContain(packageName);
      }
    }
  }
});

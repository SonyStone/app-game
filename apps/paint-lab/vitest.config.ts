import { fileURLToPath } from 'node:url';
import typegpu from 'unplugin-typegpu/vite';
import solid from 'vite-plugin-solid';
import { defineConfig } from 'vitest/config';

/** Lab unit and variant smoke tests run in Node by default; component tests opt into jsdom with a docblock. */
export default defineConfig({
  plugins: [solid(), typegpu()],
  resolve: { conditions: ['development', 'browser'] },
  test: {
    environment: 'node',
    setupFiles: [fileURLToPath(import.meta.resolve('@testing-library/jest-dom/vitest'))],
    include: ['{src,legacy}/**/*.test.{ts,tsx}']
  }
});

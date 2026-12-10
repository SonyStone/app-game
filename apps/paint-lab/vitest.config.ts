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
    // Paint's Vitest adapter replaces the engine transport with fakes, since jsdom has no WebGPU.
    setupFiles: [
      fileURLToPath(import.meta.resolve('@testing-library/jest-dom/vitest')),
      fileURLToPath(import.meta.resolve('@app-game/paint/kit/testing'))
    ],
    include: ['{src,legacy}/**/*.test.{ts,tsx}']
  }
});

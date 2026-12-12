import solid from 'vite-plugin-solid';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [solid()],
  test: {
    // Resolve primitives with the same browser runtime as the components that subscribe to them.
    server: { deps: { inline: [/@solid-primitives\//] } },
    environment: 'jsdom',
    include: ['test/**/*.test.ts'],
    setupFiles: ['./test/setup.ts']
  },
  resolve: {
    conditions: ['development', 'browser']
  }
});

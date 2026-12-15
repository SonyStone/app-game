import solid from 'vite-plugin-solid';
import { defineConfig } from 'vitest/config';
import { vitePluginMarkdown } from '../../packages/vite-plugin-markdown/src';

export default defineConfig({
  plugins: [vitePluginMarkdown(), solid()],
  resolve: { conditions: ['development', 'browser'] },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts', 'features/**/*.test.ts'],
    server: { deps: { inline: [/solid-js/, /@solidjs/, /@solid-primitives/] } }
  }
});

import { defineConfig } from 'vitest/config';
import solid from 'vite-plugin-solid';

export default defineConfig({
  plugins: [solid()],
  server: { host: '0.0.0.0' },
  test: { environment: 'node', include: ['src/**/*.test.ts'] }
});

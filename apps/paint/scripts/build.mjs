import { fileURLToPath } from 'node:url';

// Set production before loading Vite and preserve its build flags on every supported shell.
process.env.NODE_ENV = 'production';
const cli = new URL('./bin/vite.js', import.meta.resolve('vite/package.json'));
process.argv.splice(1, 1, fileURLToPath(cli), 'build');
await import(cli.href);

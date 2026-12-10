// @vitest-environment jsdom
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRoot, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import type { OperatorDescriptor } from '../../features/operators';
import { createPaintSession } from '../../features/session';
import { createLegoServices } from './LegoServices';

// The CLI starts its own Vite server, which takes several seconds while the rest of the suite runs beside it.
it('describes the operators registered by a Paint session with its LEGO host', { timeout: 30_000 }, ({ onTestFinished }) => {
  const cli = fileURLToPath(import.meta.resolve('../../../scripts/paint-introspect.mjs'));
  const { operators }: { operators: (Omit<OperatorDescriptor, 'enabled'> & { availability: string })[] } =
    JSON.parse(execFileSync(process.execPath, [cli, '--section=operators'], { encoding: 'utf8' }));

  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const session = createRoot((dispose) => {
    onTestFinished(dispose);
    const session = createPaintSession();
    createLegoServices(session);
    return session;
  });
  session.host.setEditor(document.body);
  flush();

  expect(operators.map(({ availability, ...definition }) => definition)).toEqual(
    session.commands.operators.list().map(({ enabled, ...definition }) => definition)
  );
});

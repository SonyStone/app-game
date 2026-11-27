// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { createRoot, flush } from 'solid-js';
import { afterEach, beforeAll, expect, it } from 'vitest';
import { createGrid, defaultCell, GridContext } from './grid';
import { createKits } from './kits';
import { SpawnMenu } from './SpawnMenu';

const disposers: (() => void)[] = [];
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  for (const dispose of disposers.splice(0)) {
    dispose();
  }

  flush();
  document.body.replaceChildren();
  localStorage.clear();
});

it('chooses the family a held press slides toward when the editor lies below the page top', () => {
  // The editor starts 80 px down the page: the press at page (300, 280) lies at (300, 200) in it.
  const editorTop = 80;
  const kits = createRoot((dispose) => {
    disposers.push(dispose);
    return createKits();
  });
  disposers.push(
    render(
      () => (
        <GridContext value={createGrid(() => defaultCell)}>
          <SpawnMenu
            at={{ x: 300, y: 280 - editorTop }}
            pressedAt={{ x: 300, y: 280 }}
            held={1}
            view={{ width: 1024, height: 768 }}
            hidden={false}
            presets={() => []}
            kits={kits}
            onLift={() => {}}
            onLiftKit={() => {}}
            onClose={() => {}}
          />
        </GridContext>
      ),
      document.body
    )
  );
  flush();

  // Straight up from the press: the family at the top of the ring, the first.
  const move = new MouseEvent('pointermove', { clientX: 300, clientY: 200, bubbles: true });
  Object.defineProperty(move, 'pointerId', { value: 1 });
  window.dispatchEvent(move);
  flush();
  const families = [...document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')];
  expect(families[0]!.getAttribute('aria-pressed')).toBe('true');
});

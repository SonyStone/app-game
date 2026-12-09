// @vitest-environment jsdom
import { createDocument } from '@app-game/paint-core/document';
import { render } from '@solidjs/web';
import { createRoot, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LegoServicesContext } from './LegoServices';
import { PartFrame } from './PartFrame';
import { createTestServices } from './testServices';

const disposers: (() => void)[] = [];
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  // jsdom has no popovers: opening one only has to succeed.
  HTMLElement.prototype.showPopover ??= function () {};
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const dispose of disposers.splice(0)) {
    dispose();
  }

  flush();
  document.body.replaceChildren();
  localStorage.clear();
});

it('sets the blend mode through the active layer property', () => {
  const { host, doc, spies } = mount('layers:blend', { columns: 3, rows: 1 });
  host.querySelector<HTMLButtonElement>('[aria-label="Layer blend mode"]')!.click();
  flush();
  host.ownerDocument.querySelector<HTMLButtonElement>('[role="option"][data-item="multiply"]')!.click();
  flush();
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({
    type: 'update',
    id: doc.state().activeId,
    patch: { blend: 'multiply' }
  });
});

/** Mounts part `kind` against a reactive document, without engine resources. */
function mount(kind: string, span: { columns: number; rows: number }) {
  const created = createRoot((dispose) => {
    disposers.push(dispose);
    return createTestServices();
  });
  const doc = createDocument();
  const sync = () => {
    created.setLayerState(doc.state());
    flush();
  };
  created.setLayerState(doc.state());
  created.spies.layerAction.mockImplementation((action) => {
    doc.changeLayer(action);
    sync();
  });
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(
      () => (
        <LegoServicesContext value={created.services}>
          <PartFrame kind={kind} span={span} />
        </LegoServicesContext>
      ),
      host
    )
  );
  flush();
  return { host, doc, spies: created.spies, sync };
}

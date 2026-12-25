// @vitest-environment jsdom
import { createDocument } from '@app-game/paint-core/document';
import type { Point } from '@app-game/paint-core/camera';
import { render } from '@solidjs/web';
import { ok } from 'neverthrow';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { LegoServicesContext } from '../LegoServices';
import { PartFrame } from '../PartFrame';
import { createTestServices } from '../testServices';

const disposers: (() => void)[] = [];

afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
  localStorage.clear();
});

it('shows the layer painted where the menu was called and goes down through them, press by press', async () => {
  const { button, call, find, ids } = mount();
  call({ x: 40, y: 50 });
  // Until the answer comes a press does nothing, rather than arm the canvas.
  expect(button().disabled).toBe(true);
  await settled();
  expect(find).toHaveBeenLastCalledWith({ x: 40, y: 50 });
  // The topmost is active already, so the next one is offered.
  expect(button().getAttribute('aria-label')).toBe('Layer here: Layer 1');
  expect(button().textContent).toBe('2/2');
  button().click();
  await settled();
  expect(ids.active()).toBe(ids.bottom);
  expect(button().getAttribute('aria-label')).toBe('Layer here: Layer 2');
});

it('marks a layer chosen that is active and alone there, and says when nothing is painted', async () => {
  const { button, call, find, ids } = mount();
  find.mockResolvedValue(ok([ids.top]));
  call({ x: 1, y: 1 });
  await settled();
  expect(button().getAttribute('aria-pressed')).toBe('true');
  expect(button().textContent).toBe('');

  find.mockResolvedValue(ok([]));
  call({ x: 2, y: 2 });
  await settled();
  expect(button().getAttribute('aria-label')).toBe('No layer here');
  expect(button().disabled).toBe(true);
});

it('arms the canvas where no place of the drawing was called', () => {
  const { button, spies } = mount();
  expect(button().getAttribute('aria-label')).toBe('Pick a layer from the drawing');
  button().click();
  expect(spies.pickLayer).toHaveBeenCalledTimes(1);
});

/** The part over a drawing of two layers, the upper one active, both painted wherever the menu is called. */
function mount() {
  const created = createTestServices();
  const doc = createDocument();
  const bottom = doc.state().activeId;
  doc.changeLayer({ type: 'add' });
  const top = doc.state().activeId;
  created.setLayerState(doc.state());
  created.spies.layerAction.mockImplementation((action) => {
    doc.changeLayer(action);
    created.setLayerState(doc.state());
  });
  const find = vi.fn(async (_point: Point) => ok([top, bottom]));
  const [point, setPoint] = createSignal<Point>();
  created.services.document.layersAt = find;
  created.services.workspace.penPoint = point;
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(
      () => (
        <LegoServicesContext value={created.services}>
          <PartFrame kind="layers:here" span={{ columns: 1, rows: 1 }} />
        </LegoServicesContext>
      ),
      host
    )
  );
  flush();

  return {
    button: () => host.querySelector('button')!,
    call: (at: Point) => {
      setPoint(at);
      flush();
    },
    find,
    ids: { top, bottom, active: () => doc.state().activeId },
    spies: created.spies
  };
}

async function settled() {
  await new Promise((resolve) => setTimeout(resolve));
  flush();
}

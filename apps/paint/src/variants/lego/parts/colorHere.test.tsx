// @vitest-environment jsdom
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

it('shows the color seen where the menu was called and paints with it', async () => {
  const { button, call, sample, dispatched } = mount();
  call({ x: 40, y: 50 });
  await settled();
  expect(sample).toHaveBeenLastCalledWith({ x: 40, y: 50 });
  expect(button().getAttribute('aria-label')).toBe('Color here: #336699');
  button().click();
  expect(dispatched).toHaveBeenLastCalledWith('color.set', { color: '#336699' });
});

it('arms the canvas where no place was called, and puts the pick away again', () => {
  const { button, setPicking, dispatched } = mount();
  expect(button().getAttribute('aria-label')).toBe('Pick a color from the drawing');
  button().click();
  expect(dispatched).toHaveBeenLastCalledWith('color.armPicker', undefined);
  setPicking(true);
  flush();
  expect(button().getAttribute('aria-pressed')).toBe('true');
  button().click();
  expect(dispatched).toHaveBeenLastCalledWith('color.cancelPicker', undefined);
});

function mount() {
  const { services } = createTestServices();
  const [point, setPoint] = createSignal<Point>();
  const [picking, setPicking] = createSignal(false);
  const sample = vi.fn(async (_point: Point) => ok({ color: '#336699' }));
  const dispatched = vi.fn();
  services.color.at = sample;
  services.color.picking = picking;
  services.workspace.penPoint = point;
  services.operators.observe(({ id, params }) => dispatched(id, params));
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(
      () => (
        <LegoServicesContext value={services}>
          <PartFrame kind="color:here" span={{ columns: 1, rows: 1 }} />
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
    sample,
    setPicking,
    dispatched
  };
}

async function settled() {
  await new Promise((resolve) => setTimeout(resolve));
  flush();
}

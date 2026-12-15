// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, it } from 'vitest';
import { createFlightRecorder } from './createFlightRecorder';

afterEach(() => {
  document.body.innerHTML = '';
});

it('captures pointer rings, coalesced moves, rolled-up samples commands, state diffs, and frame timings into InputRecording v1', () => {
  const [tool, setTool] = createSignal('brush');
  const [size, setSize] = createSignal(7);
  let dispose!: () => void;
  const flight = createRoot((d) => {
    dispose = d;
    return createFlightRecorder({
      enabled: true,
      observe: () => ({ tool: tool(), brush: { size: size() } }),
      inspect: () => ({ activeBrush: { name: 'Animator Pencil', size: size() } }),
      pointerCapacity: 32,
      discreteCapacity: 32,
      frameCapacity: 16
    });
  });

  const canvas = document.body.appendChild(document.createElement('canvas'));
  canvas.setAttribute('aria-label', 'Drawing');

  canvas.dispatchEvent(pointer('pointerdown', { clientX: 10, clientY: 20, pressure: 0.4, pointerType: 'pen' }));
  const move = pointer('pointermove', { clientX: 40, clientY: 50, pressure: 0.6, pointerType: 'pen' });
  Object.defineProperty(move, 'getCoalescedEvents', {
    value: () => [
      pointer('pointermove', { clientX: 25, clientY: 35, pressure: 0.5, pointerType: 'pen' }),
      pointer('pointermove', { clientX: 40, clientY: 50, pressure: 0.6, pointerType: 'pen' })
    ]
  });
  canvas.dispatchEvent(move);
  flight.command({ type: 'begin', brush: { size: 7 } });
  flight.command({ type: 'samples', samples: [{ x: 1 }, { x: 2 }], predicted: [{ x: 3 }] });
  flight.command({ type: 'samples', samples: [{ x: 4 }] });
  flight.command({ type: 'end' });
  flight.recordFrame({ type: 'frame', renderMs: 3.4, queueWaitMs: 1.2 });

  setTool('eraser');
  setSize(24);
  flush();

  const dump = flight.snapshot('Circle felt jagged');
  expect(dump.recording.version).toBe(1);
  expect(dump.recording.note).toBe('Circle felt jagged');
  expect(dump.flight.frames).toHaveLength(1);
  expect(dump.flight.frames[0]!.renderMs).toBeCloseTo(3.4, 1);
  expect(dump.flight.extra).toEqual({ activeBrush: { name: 'Animator Pencil', size: 24 } });

  const pointers = dump.recording.events.filter((e) => e.kind === 'pointer');
  expect(pointers).toHaveLength(2);
  expect(pointers[0]).toMatchObject({ type: 'pointerdown', clientX: 10, target: 'canvas[aria-label="Drawing"]' });
  expect(pointers[1]).toMatchObject({ type: 'pointermove', clientX: 40 });
  expect(pointers[1]!.kind === 'pointer' && pointers[1]!.coalesced).toHaveLength(2);

  const commands = dump.recording.events.filter((e) => e.kind === 'command');
  expect(commands.map((c) => c.kind === 'command' && (c.command as { type: string }).type)).toEqual([
    'begin',
    'samples',
    'end'
  ]);
  const rolledSamples = commands[1]!.kind === 'command' ? (commands[1]!.command as Record<string, unknown>) : {};
  expect(rolledSamples).toMatchObject({ type: 'samples', batches: 2, samples: 3, predicted: 1 });

  const stateChanges = dump.recording.events.filter((e) => e.kind === 'state');
  expect(stateChanges).toHaveLength(1);
  expect(stateChanges[0]!.kind === 'state' && stateChanges[0]!.changes).toEqual({
    tool: 'eraser',
    brush: { size: 24 }
  });
  dispose();
});

it('stays completely inert when disabled', () => {
  let dispose!: () => void;
  const flight = createRoot((d) => {
    dispose = d;
    return createFlightRecorder({ enabled: false, observe: () => ({ tool: 'brush' }) });
  });

  window.dispatchEvent(pointer('pointerdown', { clientX: 5, clientY: 5, pointerType: 'pen' }));
  flight.command({ type: 'begin' });
  const dump = flight.snapshot();
  expect(flight.enabled).toBe(false);
  expect(dump.recording.events).toEqual([]);
  dispose();
});

function pointer(type: string, init: Partial<PointerEvent> = {}): PointerEvent {
  const event = new MouseEvent(type, {
    bubbles: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    button: init.button ?? 0,
    buttons: init.buttons ?? 1
  });
  return Object.assign(event, {
    pointerId: init.pointerId ?? 1,
    pointerType: init.pointerType ?? 'pen',
    isPrimary: init.isPrimary ?? true,
    pressure: init.pressure ?? 0.5,
    tangentialPressure: 0,
    tiltX: 0,
    tiltY: 0,
    twist: 0,
    altitudeAngle: 0,
    azimuthAngle: 0,
    width: 1,
    height: 1
  }) as unknown as PointerEvent;
}

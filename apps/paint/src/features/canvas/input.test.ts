// @vitest-environment jsdom
import { defaultBrush } from '@app-game/paint-core/brush';
import { defaultCamera, screenToWorld } from '@app-game/paint-core/camera';
import { attachInput } from '@app-game/paint-core/input';
import type { PaintCommand } from '@app-game/paint-core/protocol';
import { flush } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPaintNavigation as createNavigationPuck } from '../camera';

const disposals: (() => void)[] = [];
afterEach(() => {
  disposals.splice(0).forEach((dispose) => dispose());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('input to worker contract', () => {
  it.each(['mouse', 'pen'])(
    'captures Alt at %s contact without changing the preset or leaking to later strokes',
    (pointerType) => {
      const brush = defaultBrush();
      const saved = structuredClone(brush);
      const { pointer, commands } = setup(undefined, () => brush);
      pointer('pointerdown', 400, 300, { pointerType, altKey: true });
      pointer('pointermove', 410, 310, { pointerType, altKey: false });
      pointer('pointercancel', 410, 310, { pointerType });
      pointer('pointerdown', 400, 300, { pointerType, altKey: false });
      pointer('pointerup', 410, 310, { pointerType });
      const starts = commands.filter((command) => command.type === 'begin');
      expect(starts.map((command) => command.modifiers)).toEqual([{ altKey: true }, { altKey: false }]);
      expect(starts.every((command) => command.brush === brush)).toBe(true);
      expect(brush).toEqual(saved);
    }
  );
  it('consumes Alt canvas actions without drawing, and freezes the picked world point across movement', () => {
    const run = vi.fn();
    const camera = () => ({ ...defaultCamera(), zoom: 0.2, angle: Math.PI / 3, mirrored: true });
    const { pointer, commands } = setup(undefined, defaultBrush, { enabled: (event) => event.altKey, run }, camera);
    pointer('pointerdown', 420, 330, { altKey: true, pointerType: 'pen' });
    expect(run).toHaveBeenCalledExactlyOnceWith(
      screenToWorld({ x: 420, y: 330 }, camera(), { width: 800, height: 600 }),
      { pressure: 1, altKey: true, shiftKey: false }
    );
    pointer('pointermove', 470, 350, { pointerType: 'pen' });
    pointer('pointerup', 480, 350, { pointerType: 'pen' });
    expect(commands).toEqual([]);
    pointer('pointerdown', 400, 300);
    pointer('pointermove', 410, 310, { altKey: true });
    pointer('pointerup', 410, 310);
    expect(commands.map((command) => command.type)).toEqual(['begin', 'samples', 'end']);
    expect(run).toHaveBeenCalledOnce();
  });
  it('gives a canvas action the drag of its contact and its release or cancellation', () => {
    const action = { enabled: () => true, run: vi.fn(), move: vi.fn(), end: vi.fn() };
    const { pointer, commands } = setup(undefined, defaultBrush, action);
    const world = (x: number, y: number) => screenToWorld({ x, y }, defaultCamera(), { width: 800, height: 600 });
    pointer('pointerdown', 400, 300, { pointerType: 'pen' });
    pointer('pointermove', 420, 310, { pointerType: 'pen', pressure: 0.25, shiftKey: true });
    pointer('pointerup', 420, 310, { pointerType: 'pen' });
    // The drag carries the pen pressure and modifier keys of each movement.
    expect(action.move).toHaveBeenCalledExactlyOnceWith(world(420, 310), {
      pressure: 0.25,
      altKey: false,
      shiftKey: true
    });
    expect(action.end).toHaveBeenLastCalledWith(false);
    pointer('pointerdown', 400, 300, { pointerType: 'pen' });
    pointer('pointercancel', 400, 300, { pointerType: 'pen' });
    expect(action.end).toHaveBeenLastCalledWith(true);
    expect(commands).toEqual([]);
  });
  it('lets a touch hold continue as a drag of the held finger until it lifts', () => {
    vi.useFakeTimers();
    const drag = { move: vi.fn(), end: vi.fn() };
    const { pointer, navigate } = setup(undefined, defaultBrush, undefined, defaultCamera, undefined, undefined, {
      tap: vi.fn(),
      hold: () => drag
    });
    const world = (x: number, y: number) => screenToWorld({ x, y }, defaultCamera(), { width: 800, height: 600 });
    pointer('pointerdown', 420, 330, { pointerType: 'touch' });
    vi.advanceTimersByTime(500);
    pointer('pointermove', 480, 360, { pointerType: 'touch' });
    pointer('pointerup', 480, 360, { pointerType: 'touch' });
    expect(drag.move).toHaveBeenCalledExactlyOnceWith(world(480, 360));
    expect(drag.end).toHaveBeenCalledExactlyOnceWith(false);
    expect(navigate).not.toHaveBeenCalled();

    pointer('pointerdown', 420, 330, { pointerType: 'touch' });
    vi.advanceTimersByTime(500);
    pointer('pointercancel', 420, 330, { pointerType: 'touch' });
    expect(drag.end).toHaveBeenLastCalledWith(true);
    pointer('pointermove', 450, 330, { pointerType: 'touch' });
    expect(drag.move).toHaveBeenCalledOnce();
  });
  it('hands a stroke held still to the stroke hold, whose drag then takes the pen, fingers and release', () => {
    vi.useFakeTimers();
    const order: string[] = [];
    const drag = {
      move: vi.fn(),
      fingers: vi.fn(),
      end: vi.fn(() => order.push('drag end'))
    };
    const hold = vi.fn(() => drag);
    const { pointer, commands } = setup(undefined, defaultBrush, undefined, defaultCamera, undefined, undefined, undefined, {
      strokeHold: { delay: () => 500, hold }
    });
    const world = (x: number, y: number) => screenToWorld({ x, y }, defaultCamera(), { width: 800, height: 600 });
    pointer('pointerdown', 100, 100, { pointerType: 'pen', pressure: 0.5 });
    pointer('pointermove', 300, 100, { pointerType: 'pen', pressure: 0.5 });
    vi.advanceTimersByTime(400);
    // Moving on restarts the wait; trembling within the slop does not.
    pointer('pointermove', 400, 100, { pointerType: 'pen', pressure: 0.5 });
    vi.advanceTimersByTime(300);
    pointer('pointermove', 403, 102, { pointerType: 'pen', pressure: 0.5 });
    expect(hold).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(hold).toHaveBeenCalledOnce();
    expect((hold.mock.calls[0] as unknown[])[0]).toEqual([
      expect.objectContaining(world(100, 100)),
      expect.objectContaining(world(300, 100)),
      expect.objectContaining(world(400, 100)),
      expect.objectContaining(world(403, 102))
    ]);

    const sent = commands.length;
    pointer('pointermove', 450, 150, { pointerType: 'pen', pressure: 0.7 });
    expect(drag.move).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...world(450, 150), pressure: 0.7 }));
    pointer('pointerdown', 600, 500, { pointerType: 'touch', pointerId: 7 });
    expect(drag.fingers).toHaveBeenLastCalledWith(1);
    pointer('pointerup', 600, 500, { pointerType: 'touch', pointerId: 7 });
    expect(drag.fingers).toHaveBeenLastCalledWith(0);
    pointer('pointerup', 460, 160, { pointerType: 'pen' });
    order.push(...commands.slice(sent).map((command) => command.type));
    expect(order).toEqual(['drag end', 'end']);
    expect(drag.end).toHaveBeenCalledExactlyOnceWith(false);
  });
  it('sends no predictions and starts no ink trail while a stroke hold edits the stroke, clearing the prediction shown', () => {
    vi.useFakeTimers();
    const drag = { move: vi.fn(), fingers: vi.fn(), end: vi.fn() };
    const drawn = vi.fn(),
      withheld = vi.fn();
    const { pointer, commands } = setup(undefined, defaultBrush, undefined, defaultCamera, ...noOptions, {
      predict: () => true,
      drawn,
      withheld,
      strokeHold: { delay: () => 500, hold: () => drag }
    });
    const predicted = (x: number, timeStamp: number) => ({
      getPredictedEvents: () => [{ clientX: x, clientY: 100, pressure: 0, timeStamp }]
    });
    pointer('pointerdown', 100, 100, { pointerType: 'pen', pressure: 0.5 });
    pointer('pointermove', 300, 100, { pointerType: 'pen', pressure: 0.5, timeStamp: 20, ...predicted(320, 30) });
    expect(commands.at(-1)).toHaveProperty('predicted', [expect.objectContaining({ time: 30 })]);
    vi.advanceTimersByTime(500);
    expect(commands.at(-1)).toEqual({ type: 'samples', samples: [], predicted: [] });

    const sent = commands.length;
    pointer('pointermove', 350, 150, { pointerType: 'pen', pressure: 0.5, timeStamp: 600, ...predicted(370, 610) });
    pointer('pointermove', 400, 200, { pointerType: 'pen', pressure: 0.5, timeStamp: 620, ...predicted(420, 630) });
    expect(commands).toHaveLength(sent);
    expect(drag.move).toHaveBeenCalledTimes(2);
    expect(drawn.mock.calls.map(([event]) => event.type)).toEqual(['pointerdown', 'pointermove']);
    expect(withheld.mock.calls.map(([event]) => [event.clientX, event.clientY])).toEqual([
      [350, 150],
      [400, 200]
    ]);
    pointer('pointerup', 400, 200, { pointerType: 'pen' });
    expect(commands.slice(sent).map((command) => command.type)).toEqual(['end']);
  });
  it('keeps drawing when a stroke hold declines, and cancels its drag on interruption', () => {
    vi.useFakeTimers();
    const drag = { move: vi.fn(), fingers: vi.fn(), end: vi.fn() };
    const hold = vi.fn((): typeof drag | undefined => undefined);
    const { pointer, commands } = setup(undefined, defaultBrush, undefined, defaultCamera, undefined, undefined, undefined, {
      strokeHold: { delay: () => 300, hold }
    });
    pointer('pointerdown', 100, 100, { pointerType: 'pen' });
    vi.advanceTimersByTime(300);
    expect(hold).toHaveBeenCalledOnce();
    pointer('pointermove', 200, 100, { pointerType: 'pen' });
    expect(commands.at(-1)?.type).toBe('samples');
    hold.mockReturnValue(drag);
    vi.advanceTimersByTime(300);
    expect(hold).toHaveBeenCalledTimes(2);
    pointer('pointercancel', 200, 100, { pointerType: 'pen' });
    expect(drag.end).toHaveBeenCalledExactlyOnceWith(true);
    expect(commands.at(-1)?.type).toBe('end');
  });
  it('lets an armed touch pick paint without panning and releases the action on cancellation', () => {
    let armed = true;
    const run = vi.fn(() => {
      armed = false;
    });
    const { pointer, commands, navigate } = setup(undefined, defaultBrush, { enabled: () => armed, run });
    pointer('pointerdown', 400, 300, { pointerType: 'touch' });
    pointer('pointerdown', 420, 320, { pointerType: 'touch', pointerId: 2 });
    pointer('pointermove', 430, 340, { pointerType: 'touch', pointerId: 2 });
    pointer('pointermove', 420, 320, { pointerType: 'touch' });
    pointer('pointercancel', 420, 320, { pointerType: 'touch' });
    expect(navigate).not.toHaveBeenCalled();
    expect(commands).toEqual([]);
    pointer('pointerdown', 400, 300);
    pointer('pointerup', 400, 300);
    expect(commands.map((command) => command.type)).toEqual(['begin', 'end']);
  });
  it('uses raw pen samples once, excluding the corresponding pointermove batch', () => {
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('onpointerrawupdate', null);
    vi.stubGlobal('PointerEvent', MouseEvent);
    const { commands, pointer, rawUpdate } = setup();
    pointer('pointerdown', 0, 0, { pointerType: 'pen', pressure: 0.2 });
    const data = {
      pointerType: 'pen',
      getCoalescedEvents: () => [
        { clientX: 10, clientY: 10, pressure: 0.4, timeStamp: 1 },
        { clientX: 20, clientY: 20, pressure: 0.7, timeStamp: 2 }
      ]
    };
    pointer('pointerrawupdate', 20, 20, data);
    expect(commands.at(-1)).toMatchObject({ type: 'samples', samples: [{ pressure: 0.4 }, { pressure: 0.7 }] });
    pointer('pointermove', 20, 20, data);
    pointer('pointerup', 20, 20, { pointerType: 'pen' });
    expect(
      commands
        .filter((command) => command.type === 'samples')
        .flatMap((command) => command.samples)
        .map((sample) => sample.pressure)
    ).toEqual([0.4, 0.7]);
    expect(rawUpdate).toHaveBeenCalledOnce();
  });
  it('sends predicted pen points with each move, after raw updates alone, and reports sent events', () => {
    const drawn = vi.fn();
    let predict = true;
    const more = { predict: () => predict, drawn };
    const { commands, pointer } = setup(undefined, defaultBrush, undefined, defaultCamera, ...noOptions, more);
    const world = (x: number, y: number) => screenToWorld({ x, y }, defaultCamera(), { width: 800, height: 600 });
    const predicted = { getPredictedEvents: () => [{ clientX: 40, clientY: 30, pressure: 0, timeStamp: 30 }] };
    pointer('pointerdown', 10, 10, { pointerType: 'pen', pressure: 0.5 });
    pointer('pointermove', 20, 20, { pointerType: 'pen', pressure: 0.6, timeStamp: 20, ...predicted });
    expect(commands.at(-1)).toMatchObject({
      type: 'samples',
      samples: [{ ...world(20, 20), pressure: 0.6 }],
      predicted: [{ ...world(40, 30), time: 30 }]
    });
    expect(drawn).toHaveBeenCalledTimes(2);
    expect(drawn.mock.calls.map(([event]) => event.type)).toEqual(['pointerdown', 'pointermove']);

    predict = false;
    pointer('pointermove', 25, 25, { pointerType: 'pen', pressure: 0.6, ...predicted });
    expect(commands.at(-1)).not.toHaveProperty('predicted');
    pointer('pointerup', 25, 25, { pointerType: 'pen' });
  });
  it('after raw pen updates, sends only the predicted points of the pointermove', () => {
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('onpointerrawupdate', null);
    vi.stubGlobal('PointerEvent', MouseEvent);
    const drawn = vi.fn();
    const more = { predict: () => true, drawn };
    const { commands, pointer } = setup(undefined, defaultBrush, undefined, defaultCamera, ...noOptions, more);
    const world = (x: number, y: number) => screenToWorld({ x, y }, defaultCamera(), { width: 800, height: 600 });
    pointer('pointerdown', 0, 0, { pointerType: 'pen', pressure: 0.2 });
    pointer('pointerrawupdate', 20, 20, { pointerType: 'pen', pressure: 0.4 });
    expect(commands.at(-1)).not.toHaveProperty('predicted');
    pointer('pointermove', 20, 20, {
      pointerType: 'pen',
      getPredictedEvents: () => [{ clientX: 30, clientY: 20, pressure: 0, timeStamp: 9 }]
    });
    expect(commands.at(-1)).toMatchObject({ type: 'samples', samples: [], predicted: [world(30, 20)] });
    // The pointermove sent no real samples, so it starts no ink trail.
    expect(drawn).toHaveBeenCalledTimes(2);
    // A move without predictions clears the one shown, once.
    pointer('pointermove', 21, 20, { pointerType: 'pen' });
    expect(commands.at(-1)).toEqual({ type: 'samples', samples: [], predicted: [] });
    pointer('pointermove', 22, 20, { pointerType: 'pen' });
    expect(commands.filter((command) => command.type === 'samples')).toHaveLength(3);
  });
  it('reports a pen hovering without contact, but not a mouse or a pen that draws', () => {
    const hover = vi.fn();
    const { pointer } = setup(undefined, defaultBrush, undefined, defaultCamera, ...noOptions, { hover });
    pointer('pointermove', 10, 10, { pointerType: 'mouse', buttons: 0 });
    pointer('pointermove', 10, 10, { pointerType: 'pen', buttons: 0 });
    expect(hover).toHaveBeenCalledOnce();
    pointer('pointerdown', 10, 10, { pointerType: 'pen' });
    pointer('pointermove', 20, 10, { pointerType: 'pen' });
    pointer('pointerup', 20, 10, { pointerType: 'pen', buttons: 0 });
    pointer('pointermove', 30, 10, { pointerType: 'pen', buttons: 0 });
    expect(hover).toHaveBeenCalledTimes(2);
  });
  it('preserves tilt, wheel and barrel rotation on the first and coalesced samples', () => {
    const { commands, pointer } = setup();
    pointer('pointerdown', 10, 10, { pointerType: 'pen', tiltX: 30, tiltY: -10, twist: 350, tangentialPressure: 0.4 });
    expect(commands[0]).toMatchObject({
      samples: [{ pointerType: 'pen', tiltX: 30, tiltY: -10, rotation: 350, tangentialPressure: 0.4 }]
    });
    pointer('pointermove', 20, 20, {
      pointerType: 'pen',
      getCoalescedEvents: () => [
        {
          pointerType: 'pen',
          clientX: 20,
          clientY: 20,
          pressure: 0.6,
          tiltX: 40,
          tiltY: -20,
          twist: 5,
          tangentialPressure: 0.2,
          timeStamp: 2
        }
      ]
    });
    expect(commands[1]).toMatchObject({ samples: [{ tiltX: 40, tiltY: -20, rotation: 5, tangentialPressure: 0.2 }] });
  });
  it('builds up a stationary ABR stroke and stops the timer on pen-up and disposal', () => {
    vi.useFakeTimers();
    const { commands, pointer } = setup(undefined, () => ({
      ...defaultBrush(),
      engine: { id: 'abr', settings: { values: { useBuildUp: true } } }
    }));
    pointer('pointerdown', 10, 10);
    vi.advanceTimersByTime(120);
    expect(commands.filter((command) => command.type === 'samples').length).toBeGreaterThan(0);
    pointer('pointerup', 10, 10);
    const count = commands.length;
    vi.advanceTimersByTime(120);
    expect(commands.length).toBe(count);
    pointer('pointerdown', 10, 10);
    disposals.splice(0).forEach((dispose) => dispose());
    const disposed = commands.length;
    vi.advanceTimersByTime(120);
    expect(commands.length).toBe(disposed);
  });
  it('hides the pen ring only during drawing and keeps mouse and hover feedback', () => {
    const { pointer, cursor } = setup();
    pointer('pointermove', 10, 20, { pointerType: 'pen', buttons: 0 });
    expect(cursor).toHaveBeenLastCalledWith({ x: 10, y: 20 });
    pointer('pointerdown', 10, 20, { pointerType: 'pen' });
    expect(cursor).toHaveBeenLastCalledWith(undefined);
    pointer('pointermove', 20, 20, { pointerType: 'pen' });
    expect(cursor).toHaveBeenLastCalledWith(undefined);
    pointer('pointerup', 20, 20, { pointerType: 'pen' });
    expect(cursor).toHaveBeenLastCalledWith({ x: 20, y: 20 });
    pointer('pointerdown', 30, 20);
    expect(cursor).toHaveBeenLastCalledWith({ x: 30, y: 20 });
  });
  it('does not feed a duplicate release into the filter for a stationary pen tap', () => {
    const { commands, pointer } = setup();
    pointer('pointerdown', 10, 20, { pointerType: 'pen', pressure: 0.3 });
    pointer('pointerup', 10, 20, { pointerType: 'pen', pressure: 0 });
    expect(commands.map((command) => command.type)).toEqual(['begin', 'end']);
  });
  it('uses the last contact pressure when the release adds a new endpoint', () => {
    const { commands, pointer } = setup();
    pointer('pointerdown', 10, 20, { pointerType: 'pen', pressure: 0.3 });
    pointer('pointerup', 20, 20, { pointerType: 'pen', pressure: 0 });
    expect(commands[1]).toMatchObject({ type: 'samples', samples: [{ x: -380, y: -280, pressure: 0.3 }] });
  });
  it('routes lasso samples in world coordinates and cancels interrupted selections without painting', () => {
    const selection = { enabled: () => true, begin: vi.fn(), move: vi.fn(), end: vi.fn(), cancel: vi.fn() };
    const { commands, pointer } = setup(selection);
    pointer('pointerdown', 400, 300);
    pointer('pointermove', 420, 330);
    pointer('pointerup', 440, 350);
    expect(selection.begin).toHaveBeenCalledWith({ x: 0, y: 0 }, { shiftKey: false, altKey: false });
    expect(selection.move).toHaveBeenLastCalledWith({ x: 40, y: 50 });
    expect(selection.end).toHaveBeenCalledOnce();
    pointer('pointerdown', 400, 300);
    pointer('pointercancel', 450, 350);
    expect(selection.cancel).toHaveBeenCalledOnce();
    expect(selection.end).toHaveBeenCalledOnce();
    expect(commands).toEqual([]);
  });
  it('forwards movement without waiting for a frame and sends the release endpoint before end', () => {
    const { canvas, commands, pointer } = setup();
    pointer('pointerdown', 10, 20);
    pointer('pointermove', 30, 40);
    expect(commands.map((c) => c.type)).toEqual(['begin', 'samples']);
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    pointer('pointerup', 40, 50);
    expect(commands.map((c) => c.type)).toEqual(['begin', 'samples', 'samples', 'end']);
    expect(commands[0]).toMatchObject({ samples: [{ x: -390, y: -280, pressure: 1 }] });
    expect(commands[1]).toMatchObject({ samples: [{ x: -370, y: -260 }] });
    expect(commands[2]).toMatchObject({ samples: [{ x: -360, y: -250 }] });
    expect(canvas.setPointerCapture).toHaveBeenCalledWith(1);
  });
  it('preserves each coalesced pressure sample in one message', () => {
    const { commands, pointer } = setup();
    pointer('pointerdown', 10, 20, { pointerType: 'pen', pressure: 0.2 });
    pointer('pointermove', 30, 40, {
      pointerType: 'pen',
      pressure: 0.9,
      getCoalescedEvents: () => [
        { clientX: 20, clientY: 30, pressure: 0.4, timeStamp: 10 },
        { clientX: 30, clientY: 40, pressure: 0.9, timeStamp: 20 }
      ]
    });
    pointer('pointerup', 30, 40, { pointerType: 'pen', pressure: 0 });
    const batch = commands.find((c) => c.type === 'samples');
    expect(batch?.samples.map((s) => s.pressure)).toEqual([0.4, 0.9]);
    expect(batch?.samples.map((s) => s.time)).toEqual([10, 20]);
  });
  it('skips samples that iPad Safari repeats from an earlier move, so the stroke never doubles back', () => {
    const { commands, pointer } = setup();
    const sample = (x: number) => ({ clientX: x, clientY: 0, pressure: x / 1000, timeStamp: x });
    pointer('pointerdown', 100, 0, { pointerType: 'pen', pressure: 0.1, timeStamp: 100 });
    // The pattern of WebKit bug 316105: the next move reports 101, 102 and 104 again and a late 103.
    pointer('pointermove', 104, 0, { pointerType: 'pen', getCoalescedEvents: () => [101, 102, 104].map(sample) });
    pointer('pointermove', 105, 0, {
      pointerType: 'pen',
      getCoalescedEvents: () => [101, 102, 103, 104, 105].map(sample)
    });
    pointer('pointermove', 105, 0, { pointerType: 'pen', getCoalescedEvents: () => [104, 105].map(sample) });
    const sent = commands.filter((command) => command.type === 'samples').map((command) => command.samples);
    expect(sent.map((samples) => samples.map((sample) => sample.time))).toEqual([[101, 102, 104], [105]]);
    expect(sent.flat().map((sample) => sample.pressure)).toEqual([0.101, 0.102, 0.104, 0.105]);
  });
  it('cancels touchstart on the canvas, so that iPadOS gestures cannot take a contact', () => {
    const { canvas } = setup();
    const touch = new Event('touchstart', { bubbles: true, cancelable: true });
    canvas.dispatchEvent(touch);
    expect(touch.defaultPrevented).toBe(true);
  });
  it('maps pen pressure through the device curve once, before the engine, and leaves mouse and touch alone', () => {
    const mapPressure = vi.fn((raw: number) => raw / 2);
    const { commands, pointer } = setup(undefined, defaultBrush, undefined, defaultCamera, ...noOptions, {
      mapPressure,
      predict: () => true
    });
    pointer('pointerdown', 10, 20, { pointerType: 'pen', pressure: 0.2 });
    pointer('pointermove', 30, 40, {
      pointerType: 'pen',
      getCoalescedEvents: () => [
        { clientX: 20, clientY: 30, pressure: 0.4, timeStamp: 10 },
        { clientX: 30, clientY: 40, pressure: 0.9, timeStamp: 20 }
      ],
      getPredictedEvents: () => [{ clientX: 40, clientY: 40, pressure: 0.8, timeStamp: 30 }]
    });
    // The release adds an endpoint with the last contact pressure, already mapped.
    pointer('pointerup', 40, 40, { pointerType: 'pen', pressure: 0 });
    const pressures = (from: PaintCommand[]) =>
      from.flatMap((command) => ('samples' in command ? (command.samples ?? []) : [])).map((sample) => sample.pressure);
    expect(pressures(commands)).toEqual([0.1, 0.2, 0.45, 0.45]);
    // Predicted points go through the same curve.
    expect(commands.find((command) => command.type === 'samples' && command.predicted?.length)).toMatchObject({
      predicted: [{ pressure: 0.4 }]
    });
    expect(mapPressure.mock.calls.map(([raw]) => raw)).toEqual([0.2, 0.4, 0.9, 0.8]);

    commands.length = 0;
    mapPressure.mockClear();
    pointer('pointerdown', 10, 20, { pointerType: 'mouse', pressure: 0.5 });
    pointer('pointermove', 30, 40, { pointerType: 'mouse', pressure: 0.5 });
    pointer('pointerup', 30, 40, { pointerType: 'mouse', pressure: 0 });
    pointer('pointerdown', 10, 20, { pointerType: 'touch', pointerId: 2, pressure: 0.5 });
    pointer('pointermove', 30, 40, { pointerType: 'touch', pointerId: 2, pressure: 0.5 });
    pointer('pointerup', 30, 40, { pointerType: 'touch', pointerId: 2, pressure: 0 });
    expect(pressures(commands)).toEqual([1, 1]);
    expect(mapPressure).not.toHaveBeenCalled();
  });
  it('preserves pending ink on pointercancel and can start another stroke', () => {
    const { commands, pointer } = setup();
    pointer('pointerdown', 0, 0);
    pointer('pointermove', 5, 5);
    pointer('pointercancel', 5, 5);
    pointer('pointerdown', 10, 10);
    expect(commands.map((c) => c.type)).toEqual(['begin', 'samples', 'end', 'begin']);
  });
  it('uses touch only for navigation and ignores touches landing during a pen stroke', () => {
    const { commands, pointer, navigate } = setup();
    pointer('pointerdown', 20, 20, { pointerType: 'touch' });
    pointer('pointermove', 40, 40, { pointerType: 'touch' });
    pointer('pointerup', 40, 40, { pointerType: 'touch' });
    expect(commands).toHaveLength(0);
    expect(navigate).toHaveBeenCalled();
    navigate.mockClear();
    pointer('pointerdown', 10, 10, { pointerType: 'pen' });
    pointer('pointerdown', 20, 20, { pointerType: 'touch', pointerId: 2 });
    pointer('pointermove', 40, 40, { pointerType: 'touch', pointerId: 2 });
    expect(navigate).not.toHaveBeenCalled();
    expect(commands).toHaveLength(1);
  });
  it('turns short two- and three-finger taps into shortcuts, restoring the camera they nudged', () => {
    const tap = vi.fn();
    const { pointer, navigate } = setup(undefined, defaultBrush, undefined, defaultCamera, undefined, undefined, {
      tap
    });
    const touch = (type: string, id: number, x: number, time: number) =>
      pointer(type, x, 300, { pointerType: 'touch', pointerId: id, timeStamp: time });
    touch('pointerdown', 1, 100, 0);
    touch('pointerdown', 2, 200, 20);
    touch('pointermove', 2, 204, 40);
    touch('pointerup', 1, 100, 150);
    touch('pointerup', 2, 204, 160);
    expect(tap).toHaveBeenCalledExactlyOnceWith(2);
    expect(navigate).toHaveBeenLastCalledWith(defaultCamera());

    for (const id of [1, 2, 3]) touch('pointerdown', id, id * 100, 1000);
    for (const id of [1, 2, 3]) touch('pointerup', id, id * 100, 1200);
    expect(tap).toHaveBeenLastCalledWith(3);

    // A slow tap, a pinch and a single finger are navigation, not shortcuts.
    touch('pointerdown', 1, 100, 2000);
    touch('pointerdown', 2, 200, 2000);
    touch('pointerup', 1, 100, 2500);
    touch('pointerup', 2, 200, 2500);
    touch('pointerdown', 1, 100, 3000);
    touch('pointerdown', 2, 200, 3000);
    touch('pointermove', 2, 260, 3050);
    touch('pointerup', 1, 100, 3100);
    touch('pointerup', 2, 260, 3100);
    touch('pointerdown', 1, 100, 4000);
    touch('pointerup', 1, 100, 4050);
    expect(tap).toHaveBeenCalledTimes(2);
  });
  it('holds one still finger to run the hold action, then stops navigating until the finger lifts', () => {
    vi.useFakeTimers();
    const hold = vi.fn();
    const { pointer, navigate } = setup(undefined, defaultBrush, undefined, defaultCamera, undefined, undefined, {
      tap: vi.fn(),
      hold
    });
    pointer('pointerdown', 420, 330, { pointerType: 'touch' });
    pointer('pointermove', 424, 332, { pointerType: 'touch' });
    vi.advanceTimersByTime(500);
    expect(hold).toHaveBeenCalledExactlyOnceWith(
      screenToWorld({ x: 420, y: 330 }, defaultCamera(), { width: 800, height: 600 })
    );
    navigate.mockClear();
    pointer('pointermove', 500, 400, { pointerType: 'touch' });
    expect(navigate).not.toHaveBeenCalled();
    pointer('pointerup', 500, 400, { pointerType: 'touch' });

    // Moving or adding a finger before the hold cancels it.
    pointer('pointerdown', 420, 330, { pointerType: 'touch' });
    pointer('pointermove', 450, 330, { pointerType: 'touch' });
    vi.advanceTimersByTime(500);
    pointer('pointerup', 450, 330, { pointerType: 'touch' });
    pointer('pointerdown', 420, 330, { pointerType: 'touch' });
    pointer('pointerdown', 520, 330, { pointerType: 'touch', pointerId: 2 });
    vi.advanceTimersByTime(500);
    expect(hold).toHaveBeenCalledOnce();
  });
  it('commits real samples on capture loss instead of deleting the stroke', () => {
    const { commands, pointer } = setup();
    pointer('pointerdown', 0, 0);
    pointer('pointermove', 20, 20);
    pointer('lostpointercapture', 20, 20);
    expect(commands.map((c) => c.type)).toEqual(['begin', 'samples', 'end']);
  });
  it('ignores delayed capture loss when a new stroke owns the pointer', () => {
    const { canvas, commands, pointer } = setup();
    pointer('pointerdown', 0, 0);
    pointer('pointerup', 10, 10);
    pointer('pointerdown', 20, 20);
    vi.mocked(canvas.hasPointerCapture).mockReturnValue(true);
    pointer('lostpointercapture', 10, 10);
    pointer('pointermove', 30, 30);
    pointer('pointerup', 40, 40);
    expect(commands.map((c) => c.type)).toEqual(['begin', 'samples', 'end', 'begin', 'samples', 'samples', 'end']);
  });
  it('holds Space to open navigation at the pointer and releases it without drawing', () => {
    const { pointer, puck, commands } = setup();
    pointer('pointermove', 220, 180);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }));
    flush();
    expect(puck.center()).toEqual({ x: 220, y: 180 });
    pointer('pointerdown', 200, 200);
    expect(commands).toHaveLength(0);
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space' }));
    flush();
    expect(puck.center()).toBeUndefined();
  });
  it('selects a right-drag action without sending paint commands or reopening on contextmenu', () => {
    const { pointer, puck, commands, navigate, canvas } = setup();
    pointer('pointerdown', 400, 300, { button: 2 });
    flush();
    pointer('pointermove', 300, 300);
    flush();
    expect(puck.activeAction()).toBe('rotate');
    pointer('pointermove', 280, 310);
    pointer('pointerup', 270, 320, { button: 2 });
    canvas.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(navigate).toHaveBeenCalled();
    expect(commands).toHaveLength(0);
    flush();
    expect(puck.center()).toBeUndefined();
  });
  it('does not interrupt a stroke with Space or leave navigation alive after blur', () => {
    const { pointer, puck } = setup();
    pointer('pointerdown', 20, 20);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }));
    flush();
    expect(puck.center()).toBeUndefined();
    pointer('pointerup', 20, 20);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }));
    flush();
    expect(puck.center()).toBeDefined();
    window.dispatchEvent(new Event('blur'));
    flush();
    expect(puck.center()).toBeUndefined();
  });
  it("erases with the pen's eraser end, even with the lasso, and ignores it without an eraser brush", () => {
    const eraser = { ...defaultBrush(), tool: 'eraser' as const, size: 40 };
    const selection = { enabled: () => true, begin: vi.fn(), move: vi.fn(), end: vi.fn(), cancel: vi.fn() };
    const { pointer, commands } = setup(selection, defaultBrush, undefined, defaultCamera, () => eraser);
    pointer('pointerdown', 400, 300, { pointerType: 'pen', button: 5, buttons: 32 });
    pointer('pointerup', 410, 300, { pointerType: 'pen', button: 5 });
    expect(selection.begin).not.toHaveBeenCalled();
    expect(commands[0]).toMatchObject({ type: 'begin', brush: eraser });

    const ignored = setup();
    ignored.pointer('pointerdown', 400, 300, { pointerType: 'pen', button: 5, buttons: 32 });
    expect(ignored.commands).toEqual([]);
  });
  it('lets an enabled drag adjustment consume the contact before canvas actions, ending on cancel', () => {
    const adjust = {
      enabled: vi.fn((event: { ctrlKey: boolean }) => event.ctrlKey),
      begin: vi.fn(),
      move: vi.fn(),
      end: vi.fn()
    };
    const run = vi.fn();
    const { pointer, commands } = setup(
      undefined,
      defaultBrush,
      { enabled: () => true, run },
      defaultCamera,
      undefined,
      adjust
    );
    pointer('pointerdown', 400, 300, { ctrlKey: true, altKey: true });
    pointer('pointermove', 450, 280);
    pointer('pointerup', 450, 280);
    expect(adjust.begin).toHaveBeenCalledWith({ x: 400, y: 300 });
    expect(adjust.move).toHaveBeenCalledWith({ x: 450, y: 280 });
    expect(adjust.end).toHaveBeenCalledOnce();
    expect(run).not.toHaveBeenCalled();
    expect(commands).toEqual([]);

    pointer('pointerdown', 400, 300, { ctrlKey: true });
    pointer('pointercancel', 400, 300);
    expect(adjust.end).toHaveBeenCalledTimes(2);
  });
  it('leaves the drawing alone when a tap closes a menu, and keeps every sample of a stroke that does', () => {
    let closes = true;
    const tap = { tapCloses: () => closes };
    const { commands, pointer } = setup(undefined, defaultBrush, undefined, defaultCamera, ...noOptions, tap);
    pointer('pointerdown', 400, 300, { pointerType: 'pen' });
    pointer('pointermove', 403, 302, { pointerType: 'pen' });
    pointer('pointerup', 403, 302, { pointerType: 'pen' });
    pointer('pointerdown', 400, 300, { pointerType: 'pen' });
    pointer('pointercancel', 400, 300, { pointerType: 'pen' });
    expect(commands).toEqual([]);

    pointer('pointerdown', 400, 300, { pointerType: 'pen', pressure: 0.2 });
    pointer('pointermove', 404, 300, { pointerType: 'pen', pressure: 0.4 });
    pointer('pointermove', 410, 300, { pointerType: 'pen', pressure: 0.6 });
    pointer('pointermove', 420, 300, { pointerType: 'pen', pressure: 0.8 });
    pointer('pointerup', 420, 300, { pointerType: 'pen' });
    expect(commands.map((command) => command.type)).toEqual(['begin', 'samples', 'samples', 'samples', 'end']);
    expect(commands.flatMap((command) => ('samples' in command ? command.samples : [])).map(({ x, pressure }) => [x, pressure])).toEqual(
      [[0, 0.2], [4, 0.4], [10, 0.6], [20, 0.8]]
    );

    commands.length = 0;
    closes = false;
    pointer('pointerdown', 400, 300, { pointerType: 'pen' });
    pointer('pointerup', 400, 300, { pointerType: 'pen' });
    expect(commands.map((command) => command.type)).toEqual(['begin', 'end']);
  });
  it('holds a fill or a selection back from the tap that closes a menu', () => {
    const action = { enabled: () => true, run: vi.fn(), end: vi.fn() };
    const { pointer } = setup(undefined, defaultBrush, action, defaultCamera, ...noOptions, { tapCloses: () => true });
    pointer('pointerdown', 400, 300);
    pointer('pointerup', 400, 300);
    expect(action.run).not.toHaveBeenCalled();
    pointer('pointerdown', 400, 300);
    pointer('pointermove', 420, 300);
    expect(action.run).toHaveBeenCalledOnce();
    pointer('pointerup', 420, 300);
    expect(action.end).toHaveBeenCalledOnce();
  });
  it('keeps CSS coordinates independent of canvas backing resolution', () => {
    const { canvas, commands, pointer } = setup();
    canvas.width = 1600;
    canvas.height = 1200;
    pointer('pointerdown', 400, 300);
    expect(commands[0]).toMatchObject({ samples: [{ x: 0, y: 0 }] });
  });
});

function setup(
  selection?: Parameters<typeof attachInput>[1]['selection'],
  brush = defaultBrush,
  canvasAction?: Parameters<typeof attachInput>[1]['canvasAction'],
  camera = defaultCamera,
  eraser?: Parameters<typeof attachInput>[1]['eraser'],
  adjust?: Parameters<typeof attachInput>[1]['adjust'],
  touchGestures?: Parameters<typeof attachInput>[1]['touchGestures'],
  more: Partial<Parameters<typeof attachInput>[1]> = {}
) {
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1)
  );
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const canvas = document.createElement('canvas');
  canvas.setPointerCapture = vi.fn();
  canvas.hasPointerCapture = vi.fn(() => false);
  // In the document, as in the app: the puck listens on the window.
  document.body.append(canvas);
  disposals.push(() => canvas.remove());
  const commands: PaintCommand[] = [],
    navigate = vi.fn();
  const cursor = vi.fn(),
    rawUpdate = vi.fn();
  const puck = createNavigationPuck({
    size: () => ({ width: 800, height: 600 }),
    camera: defaultCamera,
    navigate,
    viewport: () => ({ left: 0, top: 0, width: 800, height: 600 })
  });
  disposals.push(
    attachInput(canvas, {
      camera,
      size: () => ({ width: 800, height: 600 }),
      brush,
      eraser,
      adjust,
      ready: () => true,
      navigate,
      send: (c) => commands.push(c),
      cursor,
      rawUpdate,
      canvasAction,
      selection,
      touchGestures,
      puck,
      ...more
    })
  );
  // jsdom stamps events created in the same millisecond alike; browser input samples have increasing times.
  let time = 0;
  const pointer = (type: string, x: number, y: number, extra: Record<string, unknown> = {}) => {
    // Pointer events bubble, so that window listeners, such as the puck's, see them as in a browser.
    const event = new MouseEvent(type, { clientX: x, clientY: y, button: 0, buttons: 1, bubbles: true });
    const defaults = { pointerId: 1, pointerType: 'mouse', pressure: 1, timeStamp: time++ };
    for (const [key, value] of Object.entries({ ...defaults, ...extra }))
      Object.defineProperty(event, key, { value });
    canvas.dispatchEvent(event);
  };
  return { canvas, commands, navigate, pointer, puck, cursor, rawUpdate };
}

/** No eraser, drag adjustment or touch gestures, for `setup` calls that pass later options. */
const noOptions = [undefined, undefined, undefined] as const;

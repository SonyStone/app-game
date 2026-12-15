import { describeTarget, type InputRecording, type RecordedPointer, recordingVersion } from '../recording';

/** Dispatches recorded DOM input in order, preserving sample times. The caller sets the initial viewport. */
export async function dispatchRecording(canvas: HTMLCanvasElement, recording: InputRecording, signal: AbortSignal) {
  if (recording.version !== recordingVersion) {
    throw new Error(`Unsupported Paint recording version ${recording.version}.`);
  }

  await dispatchEvents(canvas, recording.events, signal);
}

/** Dispatches one pen contact directly to the canvas, including all raw and coalesced samples. */
export async function dispatchPenStroke(
  canvas: HTMLCanvasElement,
  events: RecordedPointer[],
  signal: AbortSignal,
  placement: 'center' | 'original'
) {
  const offset = placement === 'center' ? centerOffset(canvas, events) : { x: 0, y: 0 };
  await dispatchEvents(canvas, events, signal, offset);
}

async function dispatchEvents(
  canvas: HTMLCanvasElement,
  events: InputRecording['events'],
  signal: AbortSignal,
  penOffset?: { x: number; y: number }
) {
  const captures = new Map<number, Element>();
  const contacts = new Map<number, Element>();
  const origin = performance.now();
  for (const entry of events) {
    // Viewport and visibility are browser conditions. Commands and state are observations.
    if (
      entry.kind === 'command' ||
      entry.kind === 'state' ||
      entry.kind === 'viewport' ||
      entry.kind === 'visibility'
    ) {
      continue;
    }

    signal.throwIfAborted();
    const remaining = origin + entry.time - performance.now();
    if (remaining > 0) {
      await delay(remaining, signal);
      signal.throwIfAborted();
    }

    switch (entry.kind) {
      case 'pointer':
        dispatchPointer(entry);
        break;
      case 'key':
        (document.activeElement ?? document).dispatchEvent(
          stamped(new KeyboardEvent(entry.type, { ...entry, ...eventOptions }), origin + entry.time)
        );
        break;
      case 'wheel':
        hit(entry).dispatchEvent(stamped(new WheelEvent('wheel', { ...entry, ...eventOptions }), origin + entry.time));
        break;
      case 'focus':
        window.dispatchEvent(stamped(new FocusEvent(entry.type), origin + entry.time));
        break;
    }
  }

  function dispatchPointer(entry: RecordedPointer) {
    const { pointerId, type, coalesced } = entry;
    const event = makePointer(entry);
    if (coalesced) {
      const samples = coalesced.map((sample) => makePointer({ ...entry, ...sample }));
      Object.defineProperty(event, 'getCoalescedEvents', { value: () => samples });
    }

    if (penOffset) {
      canvas.dispatchEvent(event);
      return;
    }

    const pointedAt = hit(entry);
    const previousCapture = captures.get(pointerId);
    const contact = contacts.get(pointerId);
    const target =
      type === 'gotpointercapture'
        ? (matchingAncestor(contact, entry.target) ?? contact ?? pointedAt)
        : (previousCapture ?? pointedAt);

    if (type === 'pointerdown') {
      contacts.set(pointerId, target);
    } else if (type === 'gotpointercapture') {
      captures.set(pointerId, target);
    } else if (type === 'lostpointercapture' || type === 'pointercancel') {
      captures.delete(pointerId);
    }

    const allowed = target.dispatchEvent(event);
    if (type === 'pointerdown' && allowed && entry.isPrimary && entry.button === 0) {
      const focusable = target.closest<HTMLElement>(
        'button, input, select, textarea, a[href], [tabindex], [contenteditable]'
      );
      focusable?.focus({ preventScroll: true });
    }

    if (type === 'pointerup' || type === 'pointercancel') {
      contacts.delete(pointerId);
    }

    // A constructed pointer event never generates the browser's compatibility click.
    if (type === 'pointerup' && entry.isPrimary && entry.button === 0) {
      const button = contact?.closest('button, a[href], label');
      if (button?.contains(pointedAt)) {
        button.dispatchEvent(
          stamped(new PointerEvent('click', { ...entry, ...eventOptions, detail: 1 }), origin + entry.time)
        );
      }
    }
  }

  function makePointer(entry: RecordedPointer) {
    return stamped(new PointerEvent(entry.type, {
      ...entry, ...eventOptions,
      clientX: entry.clientX + (penOffset?.x ?? 0),
      clientY: entry.clientY + (penOffset?.y ?? 0)
    }), origin + entry.time);
  }

  function hit({ clientX, clientY }: { clientX: number; clientY: number }) {
    return document.elementFromPoint(clientX, clientY) ?? canvas;
  }
}

function centerOffset(canvas: HTMLCanvasElement, events: RecordedPointer[]) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const event of events) {
    for (const p of [event, ...(event.coalesced ?? [])]) {
      left = Math.min(left, p.clientX);
      right = Math.max(right, p.clientX);
      top = Math.min(top, p.clientY);
      bottom = Math.max(bottom, p.clientY);
    }
  }
  const rect = canvas.getBoundingClientRect();
  return { x: rect.left + (rect.width - left - right) / 2, y: rect.top + (rect.height - top - bottom) / 2 };
}

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', cancel, { once: true });
  });
}

function stamped<T extends Event>(event: T, time: number) {
  Object.defineProperty(event, 'timeStamp', { value: time });
  return event;
}

function matchingAncestor(element: Element | undefined, description: string | undefined) {
  for (let ancestor = element; ancestor; ancestor = ancestor.parentElement ?? undefined) {
    if (describeTarget(ancestor) === description) {
      return ancestor;
    }
  }
}

const eventOptions = { bubbles: true, composed: true, cancelable: true };

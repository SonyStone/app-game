import {
  describeTarget,
  recordingVersion,
  type InputRecording,
  type RecordedPointer
} from '../recording/inputRecording';

/** Dispatches recorded DOM input in order, preserving sample times. The caller sets the initial viewport. */
export async function dispatchRecording(canvas: HTMLCanvasElement, recording: InputRecording, signal: AbortSignal) {
  if (recording.version !== recordingVersion) {
    throw new Error(`Unsupported Paint recording version ${recording.version}.`);
  }

  const captures = new Map<number, Element>();
  const contacts = new Map<number, Element>();
  const origin = performance.now();
  for (const entry of recording.events) {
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

    const event = makePointer(entry);
    if (coalesced) {
      const samples = coalesced.map((sample) => makePointer({ ...entry, ...sample }));
      Object.defineProperty(event, 'getCoalescedEvents', { value: () => samples });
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
    return stamped(new PointerEvent(entry.type, { ...entry, ...eventOptions }), origin + entry.time);
  }

  function hit({ clientX, clientY }: { clientX: number; clientY: number }) {
    return document.elementFromPoint(clientX, clientY) ?? canvas;
  }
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

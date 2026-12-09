/** Sources of page errors captured independently of the engine message channel. */
export type PageErrorSource = 'console.error' | 'console.warn' | 'solid-strict-read' | 'window.error' | 'unhandledrejection';

type Capture = (error: { source: PageErrorSource; message: string; stack?: string }) => void;
const installed = new WeakMap<Window, { captures: Set<Capture>; dispose: () => void }>();

/** Shares one console wrapper and one set of page listeners across overlapping debug owners. */
export function capturePaintErrors(page: Window & typeof globalThis, capture: Capture) {
  const observer = installed.get(page) ?? observePage(page);
  installed.set(page, observer);
  observer.captures.add(capture);
  return () => {
    observer.captures.delete(capture);
    if (!observer.captures.size && installed.get(page) === observer) {
      observer.dispose();
      installed.delete(page);
    }
  };
}

function observePage(page: Window & typeof globalThis) {
  const captures = new Set<Capture>();
  const diagnostics = new AbortController();
  const { console } = page;
  const restore = [wrap('error'), wrap('warn')];
  page.addEventListener('error', (event) => {
    report('window.error', event.message || messageOf(event.error), stackOf(event.error) ??
      (event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : undefined));
  }, { signal: diagnostics.signal });
  page.addEventListener('unhandledrejection', (event) => {
    report('unhandledrejection', messageOf(event.reason), stackOf(event.reason));
  }, { signal: diagnostics.signal });

  return {
    captures,
    dispose() {
      diagnostics.abort();
      for (const undo of restore) {
        undo();
      }
    }
  };

  function wrap(level: 'error' | 'warn') {
    const original = console[level];
    const wrapped = (...args: unknown[]) => {
      original.apply(console, args);
      try {
        const message = args.slice(0, 12).map((arg) => messageOf(arg).slice(0, 2_048)).join(' ');
        const source: PageErrorSource = message.includes('STRICT_READ_UNTRACKED') ? 'solid-strict-read' : `console.${level}`;
        report(source, message, args.slice(0, 12).map(stackOf).find(Boolean) ?? new Error().stack);
      } catch {
        // Diagnostics must preserve console behavior even for exotic or revoked objects.
      }
    };
    console[level] = wrapped;
    return () => {
      if (console[level] === wrapped) {
        console[level] = original;
      }
    };
  }

  function report(source: PageErrorSource, message: string, stack?: string) {
    for (const record of captures) {
      record({ source, message, stack });
    }
  }
}

function messageOf(value: unknown): string {
  try {
    if (value && typeof value === 'object' && 'message' in value && typeof value.message === 'string') {
      return value.message;
    }

    return String(value);
  } catch {
    return '[unprintable value]';
  }
}

/** Extracts an available stack from structured engine diagnostics or page exceptions. */
export function stackOf(value: unknown): string | undefined {
  try {
    if (value && typeof value === 'object' && 'stack' in value && typeof value.stack === 'string') {
      return value.stack;
    }
  } catch {
    // A diagnostic getter may throw.
  }
}

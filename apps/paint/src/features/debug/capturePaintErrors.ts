/** Sources of page errors captured independently of the engine message channel. */
export type PageErrorSource = 'console.error' | 'console.warn' | 'solid-strict-read' | 'window.error' | 'unhandledrejection';

/**
 * Shares page listeners across debug owners and returns a disposer for this subscription. While captured,
 * `console.error` and `console.warn` run through a wrapper in this file, so `vite.config.ts` lists the file in
 * `server.sourcemapIgnoreList`, which lets browser DevTools skip the wrapper when it shows a message's origin.
 * Playwright's `ConsoleMessage.location()` reads the first CDP call frame and ignores that list, so it still reports
 * this file.
 */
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

type Capture = (error: {
  source: PageErrorSource;
  message: string;
  stack?: string;
  warning?: true;
  fallbackStack?: () => string | undefined;
}) => void;
const installed = new WeakMap<Window, { captures: Set<Capture>; dispose: () => void }>();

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
        const values = args.slice(0, 12);
        const message = values.map((arg) => messageOf(arg).slice(0, 2_048)).join(' ');
        const source: PageErrorSource = message.includes('STRICT_READ_UNTRACKED') ? 'solid-strict-read' : `console.${level}`;
        const stack = values.map(stackOf).find(Boolean);
        if (level === 'warn') {
          report(source, message, stack, { warning: true });
        } else {
          report(source, message, stack, { fallbackStack: () => new Error().stack });
        }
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

  function report(source: PageErrorSource, message: string, stack?: string, options?: Pick<Parameters<Capture>[0], 'warning' | 'fallbackStack'>) {
    for (const record of captures) {
      record({ source, message, stack, ...options });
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

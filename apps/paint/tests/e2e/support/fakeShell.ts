import type { Page } from '@playwright/test';

/**
 * Stands in for the Android shell's bridge before the page loads: answers its calls, hands over the images given to
 * {@link shareWithPaint} and keeps what the page shares back; see `features/native-shell`.
 */
export function installFakeShell(page: Page) {
  return page.addInitScript(() => {
    const listeners = new Set<(event: MessageEvent) => void>();
    const send = (message: object) =>
      listeners.forEach((listener) => listener(new MessageEvent('message', { data: JSON.stringify(message) })));
    const waiting: { url: string; name: string; mime: string }[] = [];
    const outgoing = new Map<string, { name: string; share: boolean; data: string }>();
    const shell = {
      shared: [] as { name: string; data: string }[],
      give(file: (typeof waiting)[number]) {
        waiting.push(file);
        send({ kind: 'event', name: 'shared', data: {} });
      }
    };
    const answers: Record<string, (params: Record<string, unknown>) => object> = {
      info: () => ({ shell: 'paint-android', capabilities: ['takeShared', 'saveBegin'], events: ['shared'] }),
      takeShared: () => ({ files: waiting.splice(0) }),
      saveBegin(params) {
        const id = `save-${outgoing.size}`;
        outgoing.set(id, { name: params.name as string, share: params.share === true, data: '' });
        return { id };
      },
      saveChunk(params) {
        outgoing.get(params.id as string)!.data += params.data as string;
        return {};
      },
      saveEnd(params) {
        const file = outgoing.get(params.id as string)!;
        if (file.share) {
          shell.shared.push(file);
        }

        return { name: file.name, uri: '' };
      }
    };
    Object.assign(globalThis, {
      __fakeShell: shell,
      paintShell: {
        addEventListener: (_type: string, listener: (event: MessageEvent) => void) => listeners.add(listener),
        postMessage(text: string) {
          const { id, kind, method, params } = JSON.parse(text);
          if (kind === 'request') {
            const result = answers[method]?.(params);
            queueMicrotask(() => send({ kind: 'response', id, ...(result ? { result } : { error: { code: 'unknown-method' } }) }));
          }
        }
      }
    });
  });
}

/** Shares a PNG with Paint, as another Android app does. */
export function shareWithPaint(page: Page, name: string, png: Buffer) {
  return page.evaluate(
    ([name, data]) =>
      (globalThis as unknown as { __fakeShell: { give: (file: object) => void } }).__fakeShell.give({
        url: `data:image/png;base64,${data}`,
        name: name!,
        mime: 'image/png'
      }),
    [name, png.toString('base64')]
  );
}

/** The pictures Paint handed to the share sheet, as PNG bytes. */
export async function sharedByPaint(page: Page) {
  const files = await page.evaluate(
    () => (globalThis as unknown as { __fakeShell: { shared: { name: string; data: string }[] } }).__fakeShell.shared
  );
  return files.map(({ name, data }) => ({ name, png: Buffer.from(data, 'base64') }));
}

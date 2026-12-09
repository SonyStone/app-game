/**
 * Reads MCP frames from a byte stream. Newline-delimited JSON is the default.
 * A client that sends LSP `Content-Length` headers, including Cursor and Claude
 * Desktop, is answered in that framing.
 */

const maxFrameBytes = 64 * 1024 * 1024;

/**
 * @typedef {{ framing: 'ndjson' | 'content-length', text: string, error?: string }} DevtoolsFrame
 */

/** Incremental decoder. `push` returns the frames completed by this chunk. */
export function createFrameDecoder() {
  let buffer = Buffer.alloc(0);

  return {
    /** @param {Buffer | Uint8Array | string} chunk @returns {DevtoolsFrame[]} */
    push(chunk) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      buffer = Buffer.concat([buffer, bytes]);

      if (buffer.length > maxFrameBytes) {
        buffer = Buffer.alloc(0);
        throw new Error('Paint DevTools frame exceeded 64MB.');
      }

      /** @type {DevtoolsFrame[]} */
      const frames = [];

      while (true) {
        const frame = take();

        if (!frame) {
          break;
        }

        frames.push(frame);
      }

      return frames;
    }
  };

  /** @returns {DevtoolsFrame | null} */
  function take() {
    while (buffer.length > 0) {
      skipWhitespace();

      if (buffer.length === 0) {
        return null;
      }

      const first = buffer[0];

      if (first === 0x7b) {
        const newline = buffer.indexOf(0x0a);

        if (newline < 0) {
          return null;
        }

        const text = buffer.subarray(0, newline).toString('utf8').replace(/\r$/, '');
        buffer = buffer.subarray(newline + 1);
        return { framing: 'ndjson', text };
      }

      if (first === 0x43 || first === 0x63) {
        return takeContentLength();
      }

      const newline = buffer.indexOf(0x0a);

      if (newline < 0) {
        return null;
      }

      const text = buffer.subarray(0, newline).toString('utf8').trim();
      buffer = buffer.subarray(newline + 1);

      if (text) {
        return { framing: 'ndjson', text };
      }
    }

    return null;
  }

  /** @returns {DevtoolsFrame | null} */
  function takeContentLength() {
    const separator = buffer.indexOf('\r\n\r\n');
    const newline = buffer.indexOf(0x0a);

    // A plain line that happens to start with "C" is newline-delimited JSON, not a header.
    if (newline >= 0 && (separator < 0 || newline < separator) && !buffer.subarray(0, newline).includes(0x0d)) {
      const text = buffer.subarray(0, newline).toString('utf8').trim();
      buffer = buffer.subarray(newline + 1);

      if (!text) {
        return take();
      }

      return { framing: 'ndjson', text };
    }

    if (separator < 0) {
      return null;
    }

    const header = buffer.subarray(0, separator).toString('latin1');
    const match = /content-length:\s*(\d+)/i.exec(header);

    if (!match) {
      buffer = buffer.subarray(separator + 4);
      return { framing: 'content-length', text: '', error: 'Missing Content-Length header.' };
    }

    const length = Number(match[1]);
    const start = separator + 4;

    if (buffer.length < start + length) {
      return null;
    }

    const text = buffer.subarray(start, start + length).toString('utf8');
    buffer = buffer.subarray(start + length);
    return { framing: 'content-length', text };
  }

  function skipWhitespace() {
    let index = 0;

    while (index < buffer.length && (buffer[index] === 0x20 || buffer[index] === 0x09 || buffer[index] === 0x0d || buffer[index] === 0x0a)) {
      index += 1;
    }

    if (index > 0) {
      buffer = buffer.subarray(index);
    }
  }
}

/** @param {unknown} message @param {'ndjson' | 'content-length'} framing */
export function encodeFrame(message, framing) {
  const json = JSON.stringify(message);

  if (framing === 'content-length') {
    return `Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`;
  }

  return `${json}\n`;
}

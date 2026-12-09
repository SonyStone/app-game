/**
 * Reads MCP frames from a byte stream. Newline-delimited JSON is the default.
 * A client that sends LSP `Content-Length` headers, including Cursor and Claude
 * Desktop, is answered in that framing.
 *
 * A frame is at most 64 MiB, counted before the bytes are decoded and including the spaces that precede it. An NDJSON
 * line longer than that, and a `Content-Length` whose value is above it, produce
 * an error frame. The decoder then discards exactly that frame: the line through
 * its newline, or the declared body. Leading zeros on `Content-Length` are not
 * part of the value. A length that is not a safe integer after those zeros are
 * stripped cannot be discarded exactly, so the decoder returns `fatal` and
 * ignores every later byte. The server writes that message to stderr.
 */

const maxFrameBytes = 64 * 1024 * 1024;

/**
 * @typedef {{ framing: 'ndjson' | 'content-length', text: string, error?: string, fatal?: boolean }} DevtoolsFrame
 */

/** Incremental decoder. `push` returns the frames completed by this chunk. */
export function createFrameDecoder() {
  let buffer = Buffer.alloc(0);
  /** Bytes still to discard after an over-long Content-Length, so the next request is not stuck behind it. */
  let skipRemaining = 0;
  /** An NDJSON line already crossed the cap. Drop bytes until its newline, then report the error. */
  let discardingLine = false;
  /** A Content-Length was not a bounded decimal. Later bytes are not frames. */
  let stopped = false;
  /** Spaces and tabs already skipped at the start of the current line; they count toward its size. */
  let leading = 0;

  return {
    /** @param {Buffer | Uint8Array | string} chunk @returns {DevtoolsFrame[]} */
    push(chunk) {
      if (stopped) {
        return [];
      }

      let bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);

      if (skipRemaining > 0) {
        if (bytes.length <= skipRemaining) {
          skipRemaining -= bytes.length;
          return [];
        }

        bytes = bytes.subarray(skipRemaining);
        skipRemaining = 0;
      }

      buffer = Buffer.concat([buffer, bytes]);

      /** @type {DevtoolsFrame[]} */
      const frames = [];

      while (!stopped) {
        const frame = take();

        if (!frame) {
          break;
        }

        // The skipped spaces belonged to this frame, whichever framing it used.
        leading = 0;
        frames.push(frame);
      }

      return frames;
    }
  };

  /** @returns {DevtoolsFrame | null} */
  function take() {
    if (discardingLine) {
      return finishDiscardedLine();
    }

    while (buffer.length > 0) {
      skipWhitespace();

      if (buffer.length === 0) {
        return null;
      }

      const header = headerNameMatch(buffer);

      if (header === 'exact') {
        return takeContentLength();
      }

      const newline = buffer.indexOf(0x0a);

      if (newline < 0) {
        if (buffer.length + leading > maxFrameBytes) {
          buffer = Buffer.alloc(0);
          leading = 0;
          discardingLine = true;
        }

        return null;
      }

      const size = newline + leading;
      leading = 0;
      if (size > maxFrameBytes) {
        buffer = buffer.subarray(newline + 1);
        return oversizedLine();
      }

      // A finished line that never became "Content-Length:" is NDJSON, including
      // one that starts with "C" and ends with CRLF.
      return takeLine(newline);
    }

    return null;
  }

  /** @returns {DevtoolsFrame | null} */
  function finishDiscardedLine() {
    const newline = buffer.indexOf(0x0a);

    if (newline < 0) {
      buffer = Buffer.alloc(0);
      return null;
    }

    buffer = buffer.subarray(newline + 1);
    discardingLine = false;
    return oversizedLine();
  }

  /** @returns {DevtoolsFrame} */
  function oversizedLine() {
    return { framing: 'ndjson', text: '', error: 'Paint DevTools frame exceeded 64MB.' };
  }

  /** @returns {DevtoolsFrame | null} */
  function takeLine(newline) {
    const text = buffer.subarray(0, newline).toString('utf8').replace(/\r$/, '').trim();
    buffer = buffer.subarray(newline + 1);

    if (!text) {
      return take();
    }

    return { framing: 'ndjson', text };
  }

  /** @returns {DevtoolsFrame | null} */
  function takeContentLength() {
    const separator = buffer.indexOf('\r\n\r\n');
    const newline = buffer.indexOf(0x0a);

    // The header name matched, but this line uses LF only. Treat it as NDJSON
    // so a malformed line cannot wait forever for a blank CRLF line.
    if (newline >= 0 && (separator < 0 || newline < separator) && !buffer.subarray(0, newline).includes(0x0d)) {
      if (newline + leading > maxFrameBytes) {
        buffer = buffer.subarray(newline + 1);
        return oversizedLine();
      }

      return takeLine(newline);
    }

    if (separator < 0) {
      if (buffer.length + leading > maxFrameBytes) {
        return stopStream('Paint DevTools frame exceeded 64MB.');
      }

      return null;
    }

    if (separator + leading > maxFrameBytes) {
      return stopStream('Paint DevTools frame exceeded 64MB.');
    }

    const header = buffer.subarray(0, separator).toString('latin1');
    const length = contentLengthOf(header);
    const start = separator + 4;

    if (!length) {
      buffer = buffer.subarray(start);
      return { framing: 'content-length', text: '', error: 'Invalid Content-Length header.' };
    }

    if (length.kind === 'fatal') {
      return stopStream('Content-Length is not a bounded decimal. Paint DevTools stopped reading the stream.');
    }

    if (length.kind === 'over') {
      const available = Math.max(0, buffer.length - start);
      const consume = Math.min(available, length.value);
      buffer = buffer.subarray(start + consume);
      skipRemaining = length.value - consume;
      return { framing: 'content-length', text: '', error: 'Content-Length exceeds the 64MB decoder limit.' };
    }

    if (buffer.length < start + length.value) {
      return null;
    }

    const text = buffer.subarray(start, start + length.value).toString('utf8');
    buffer = buffer.subarray(start + length.value);
    return { framing: 'content-length', text };
  }

  /** @param {string} error @returns {DevtoolsFrame} */
  function stopStream(error) {
    buffer = Buffer.alloc(0);
    skipRemaining = 0;
    discardingLine = false;
    stopped = true;
    return { framing: 'content-length', text: '', error, fatal: true };
  }

  function skipWhitespace() {
    let index = 0;

    while (index < buffer.length && (buffer[index] === 0x20 || buffer[index] === 0x09 || buffer[index] === 0x0d || buffer[index] === 0x0a)) {
      if (buffer[index] === 0x0a) {
        leading = 0;
      } else {
        leading += 1;
      }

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

/**
 * The Content-Length value. Leading zeros are not significant. More than 15
 * significant digits is not a safe integer, so the frame boundary cannot be
 * discarded exactly (`fatal`). A safe integer above 64 MiB is `over`.
 * `undefined` means a header line is missing or has trailing junk.
 *
 * @param {string} header
 * @returns {{ kind: 'ok', value: number } | { kind: 'over', value: number } | { kind: 'fatal' } | undefined}
 */
function contentLengthOf(header) {
  /** @type {string | undefined} */
  let digits;

  for (const line of header.split('\r\n')) {
    if (!line || !/^content-length:/i.test(line)) {
      continue;
    }

    const match = /^Content-Length: *(\d+)\r?$/i.exec(line);

    if (!match || digits !== undefined) {
      return undefined;
    }

    digits = match[1];
  }

  if (digits === undefined) {
    return undefined;
  }

  const stripped = digits.replace(/^0+/, '') || '0';

  if (stripped.length > 15) {
    return { kind: 'fatal' };
  }

  const value = Number(stripped);

  if (!Number.isSafeInteger(value)) {
    return { kind: 'fatal' };
  }

  if (value > maxFrameBytes) {
    return { kind: 'over', value };
  }

  return { kind: 'ok', value };
}

const contentLengthHeader = 'content-length:';

/**
 * `exact` once the full header name is in the buffer. `prefix` while the bytes
 * so far could still grow into that name. Anything else is an NDJSON line.
 *
 * @param {Buffer} buffer
 * @returns {'exact' | 'prefix' | 'none'}
 */
function headerNameMatch(buffer) {
  const length = contentLengthHeader.length;
  const available = Math.min(buffer.length, length);

  for (let index = 0; index < available; index += 1) {
    if (lowerByte(buffer[index]) !== contentLengthHeader.charCodeAt(index)) {
      return 'none';
    }
  }

  return available === length ? 'exact' : 'prefix';
}

/** @param {number} byte */
function lowerByte(byte) {
  return byte >= 0x41 && byte <= 0x5a ? byte + 0x20 : byte;
}

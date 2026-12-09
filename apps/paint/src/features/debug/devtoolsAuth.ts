import { timingSafeEqual } from 'node:crypto';
import { devtoolsClientProtocolPrefix } from '../../../scripts/paint-devtools/limits.mjs';

/** Close code for a DevTools upgrade that fails the origin, address, or token check. */
export const devtoolsAuthCloseCode = 1008;

/** A connection the bridge will keep, or a close the bridge will send. */
export type DevtoolsAuthDecision =
  | { ok: true; role: 'client' | 'tab' }
  | { ok: false; code: typeof devtoolsAuthCloseCode; reason: string };

/**
 * Decides whether an upgrade may stay open.
 *
 * Clients must come from loopback and present the server token as a
 * `paint-devtools.<token>` subprotocol. The token is not taken from the query
 * string. Tabs must send an Origin equal to the Host they were served from, or
 * to Vite's configured `server.origin`, and must also be loopback unless
 * `allowLanTabs` is set (`PAINT_DEVTOOLS_LAN=1` on the dev server). A socket
 * accepted as a tab cannot later act as a client; the bridge binds the role.
 */
export function authorizeDevtoolsUpgrade(input: {
  originHeader: string | undefined;
  hostHeader: string | undefined;
  encrypted: boolean;
  configuredOrigin: string | undefined;
  remoteAddress: string | undefined;
  protocols: readonly string[];
  token: string;
  allowLanTabs: boolean;
}): DevtoolsAuthDecision {
  const presented = tokenFromProtocols(input.protocols);

  if (presented !== undefined) {
    if (!input.token || !tokenEquals(presented, input.token)) {
      return reject('Paint DevTools rejected the client token.');
    }

    if (!isLoopbackAddress(input.remoteAddress)) {
      return reject('Paint DevTools clients must connect from the local machine.');
    }

    return { ok: true, role: 'client' };
  }

  const origin = canonicalOrigin(input.originHeader);
  const allowed = allowedOrigins(input.hostHeader, input.encrypted, input.configuredOrigin);

  if (origin && allowed.includes(origin)) {
    if (isLoopbackAddress(input.remoteAddress) || input.allowLanTabs) {
      return { ok: true, role: 'tab' };
    }

    return reject('Paint DevTools allows LAN tabs only when PAINT_DEVTOOLS_LAN=1.');
  }

  if (!origin) {
    return reject('Paint DevTools requires the client token or a browser Origin from this dev server.');
  }

  return reject('Paint DevTools rejected this Origin.');
}

/** Splits a `Sec-WebSocket-Protocol` header into protocol tokens. */
export function parseWebSocketProtocols(header: string | string[] | undefined) {
  const raw = Array.isArray(header) ? header.join(',') : header ?? '';
  return raw.split(',').map((part) => part.trim()).filter((part) => part.length > 0);
}

/** True for IPv4 and IPv6 loopback peers, including IPv4-mapped IPv6. */
export function isLoopbackAddress(address: string | undefined) {
  if (!address) {
    return false;
  }

  if (address === '::1' || address === '127.0.0.1') {
    return true;
  }

  return address.startsWith('127.') || address.startsWith('::ffff:127.');
}

/**
 * The token carried by a client subprotocol, or `undefined` when the client did
 * not offer one. An empty token is still an attempt to authenticate.
 */
export function tokenFromProtocols(protocols: readonly string[]) {
  for (const protocol of protocols) {
    if (protocol.startsWith(devtoolsClientProtocolPrefix)) {
      return protocol.slice(devtoolsClientProtocolPrefix.length);
    }
  }

  return undefined;
}

function reject(reason: string): DevtoolsAuthDecision {
  return { ok: false, code: devtoolsAuthCloseCode, reason };
}

function allowedOrigins(hostHeader: string | undefined, encrypted: boolean, configuredOrigin: string | undefined) {
  const origins: string[] = [];
  const scheme = encrypted ? 'https' : 'http';

  if (hostHeader) {
    const origin = canonicalOrigin(`${scheme}://${hostHeader}`);

    if (origin) {
      origins.push(origin);
    }
  }

  const configured = canonicalOrigin(configuredOrigin);

  if (configured && !origins.includes(configured)) {
    origins.push(configured);
  }

  return origins;
}

function canonicalOrigin(value: string | undefined) {
  if (!value) {
    return undefined;
  }

  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}

function tokenEquals(presented: string, expected: string) {
  const left = Buffer.from(presented);
  const right = Buffer.from(expected);

  if (left.length !== right.length || left.length === 0) {
    return false;
  }

  return timingSafeEqual(left, right);
}

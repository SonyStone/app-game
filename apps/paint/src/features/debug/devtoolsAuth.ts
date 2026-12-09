import { timingSafeEqual } from 'node:crypto';
import {
  devtoolsClientProtocolPrefix,
  devtoolsInstanceProtocolPrefix
} from '../../../scripts/paint-devtools/limits.mjs';

/** A connection the bridge will keep, or an HTTP rejection written before the upgrade. */
export type DevtoolsAuthDecision =
  | { ok: true; role: 'client' | 'tab' }
  | { ok: false; status: 401 | 403; reason: string };

/**
 * Decides whether an upgrade may proceed. The `Host` header is not an input:
 * a page can choose it, so it cannot define the allowed `Origin`.
 *
 * Clients must come from loopback and present the server token as a
 * `paint-devtools.<token>` subprotocol together with
 * `paint-devtools-instance.<instance>`. The token is not taken from the query
 * string. A wrong token or a different instance is rejected even when `Origin`
 * is trusted. The instance distinguishes a server that reused the port, or the
 * pid, from the one that wrote the credential file.
 *
 * Tabs must come from loopback and send an `Origin` on this allowlist, scheme
 * and port exact: `http(s)://localhost:<port>`, `127.0.0.1:<port>`,
 * `[::1]:<port>`, plus Vite's `server.origin` when that is set. A loopback peer
 * cannot use any other origin. That is the DNS-rebinding case, where the
 * browser's origin is an attacker name and the TCP peer is 127.0.0.1.
 *
 * A device reaches this same loopback tab by `adb reverse tcp:<port> tcp:<port>`
 * and opening `http://localhost:<port>`. Vite may listen on every interface, but the bridge refuses remote upgrades.
 */
export function authorizeDevtoolsUpgrade(input: {
  originHeader: string | undefined;
  encrypted: boolean;
  /** Listening port. Loopback origins must use this port. */
  port: number;
  configuredOrigin: string | undefined;
  remoteAddress: string | undefined;
  protocols: readonly string[];
  token: string;
  instance: string;
}): DevtoolsAuthDecision {
  const presented = tokenFromProtocols(input.protocols);

  if (presented !== undefined) {
    if (!input.token || !devtoolsTokensEqual(presented, input.token)) {
      return reject(401, 'Paint DevTools rejected the client token.');
    }

    const instance = instanceFromProtocols(input.protocols);

    if (instance === undefined || !input.instance || !devtoolsTokensEqual(instance, input.instance)) {
      return reject(401, 'Paint DevTools rejected the client instance.');
    }

    if (!isLoopbackAddress(input.remoteAddress)) {
      return reject(403, 'Paint DevTools clients must connect from the local machine.');
    }

    return { ok: true, role: 'client' };
  }

  if (!isLoopbackAddress(input.remoteAddress)) {
    return reject(403, 'Paint DevTools tabs must connect from the local machine.');
  }

  const origin = canonicalOrigin(input.originHeader);

  if (!origin) {
    return reject(403, 'Paint DevTools requires the client token or a browser Origin from this dev server.');
  }

  if (!isAllowedTabOrigin(origin, input)) {
    return reject(403, 'Paint DevTools rejected this Origin.');
  }

  return { ok: true, role: 'tab' };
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
 * not offer one. An instance subprotocol is not a client token. An empty token
 * is still an attempt to authenticate.
 */
export function tokenFromProtocols(protocols: readonly string[]) {
  for (const protocol of protocols) {
    if (protocol.startsWith(devtoolsInstanceProtocolPrefix)) {
      continue;
    }

    if (protocol.startsWith(devtoolsClientProtocolPrefix)) {
      return protocol.slice(devtoolsClientProtocolPrefix.length);
    }
  }

  return undefined;
}

/**
 * The instance id carried beside the client token, or `undefined` when the
 * client did not offer one. An empty id is still an attempt.
 */
export function instanceFromProtocols(protocols: readonly string[]) {
  for (const protocol of protocols) {
    if (protocol.startsWith(devtoolsInstanceProtocolPrefix)) {
      return protocol.slice(devtoolsInstanceProtocolPrefix.length);
    }
  }

  return undefined;
}

/** Constant-time string compare. Different lengths and empty tokens never match. */
export function devtoolsTokensEqual(presented: string, expected: string) {
  const left = Buffer.from(presented);
  const right = Buffer.from(expected);

  if (left.length !== right.length || left.length === 0) {
    return false;
  }

  return timingSafeEqual(left, right);
}

function reject(status: 401 | 403, reason: string): DevtoolsAuthDecision {
  return { ok: false, status, reason };
}

function isAllowedTabOrigin(origin: string, input: Parameters<typeof authorizeDevtoolsUpgrade>[0]) {
  const scheme = input.encrypted ? 'https' : 'http';

  if (loopbackOrigins(scheme, input.port).includes(origin)) {
    return true;
  }

  const configured = canonicalOrigin(input.configuredOrigin);
  return configured === origin;
}

function loopbackOrigins(scheme: 'http' | 'https', port: number) {
  return ['localhost', '127.0.0.1', '[::1]'].map((host) => originFor(scheme, host, port));
}

function originFor(scheme: 'http' | 'https', host: string, port: number) {
  const formatted = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const url = new URL(`${scheme}://${formatted}`);
  url.port = String(port);
  return url.origin;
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

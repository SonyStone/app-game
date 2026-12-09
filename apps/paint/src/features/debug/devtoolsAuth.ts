import { timingSafeEqual } from 'node:crypto';
import {
  devtoolsClientProtocolPrefix,
  devtoolsPairProtocolPrefix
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
 * `paint-devtools.<token>` subprotocol. The token is not taken from the query
 * string. A wrong client token is rejected even when `Origin` is trusted.
 *
 * Tabs must send an `Origin` on this allowlist, scheme and port exact:
 * `http(s)://localhost:<port>`, `127.0.0.1:<port>`, `[::1]:<port>`, plus Vite's
 * `server.origin` when that is set. Loopback peers are limited to those
 * origins and do not need a pairing token.
 *
 * With `allowLanTabs` (`PAINT_DEVTOOLS_LAN=1`), a non-loopback peer may also
 * use an origin whose host is one of `lanHosts` or matches Vite's
 * `server.allowedHosts`. That peer must present `paint-devtools-pair.<token>`.
 * A loopback peer cannot use a LAN-only origin: that is the DNS-rebinding case
 * where the browser's origin is an attacker name and the TCP peer is 127.0.0.1.
 */
export function authorizeDevtoolsUpgrade(input: {
  originHeader: string | undefined;
  encrypted: boolean;
  /** Listening port. Loopback and LAN origins must use this port. */
  port: number;
  configuredOrigin: string | undefined;
  /** Vite `server.allowedHosts`. Consulted only for non-loopback peers in LAN mode. */
  allowedHosts?: true | readonly string[];
  /** LAN addresses the dev server printed a pairing URL for. */
  lanHosts?: readonly string[];
  remoteAddress: string | undefined;
  protocols: readonly string[];
  token: string;
  pairToken: string;
  allowLanTabs: boolean;
}): DevtoolsAuthDecision {
  const presented = tokenFromProtocols(input.protocols);

  if (presented !== undefined) {
    if (!input.token || !devtoolsTokensEqual(presented, input.token)) {
      return reject(401, 'Paint DevTools rejected the client token.');
    }

    if (!isLoopbackAddress(input.remoteAddress)) {
      return reject(403, 'Paint DevTools clients must connect from the local machine.');
    }

    return { ok: true, role: 'client' };
  }

  const origin = canonicalOrigin(input.originHeader);
  const kind = origin ? classifyOrigin(origin, input) : undefined;

  if (!kind) {
    if (!origin) {
      return reject(403, 'Paint DevTools requires the client token or a browser Origin from this dev server.');
    }

    return reject(403, 'Paint DevTools rejected this Origin.');
  }

  if (isLoopbackAddress(input.remoteAddress)) {
    if (kind === 'lan') {
      return reject(403, 'Paint DevTools rejected this Origin.');
    }

    return { ok: true, role: 'tab' };
  }

  if (!input.allowLanTabs) {
    return reject(403, 'Paint DevTools allows LAN tabs only when PAINT_DEVTOOLS_LAN=1.');
  }

  const pair = pairTokenFromProtocols(input.protocols);

  if (pair === undefined) {
    return reject(403, 'Paint DevTools requires a LAN pairing token. Open the pairing URL from the Vite terminal.');
  }

  if (!input.pairToken || !devtoolsTokensEqual(pair, input.pairToken)) {
    return reject(401, 'Paint DevTools rejected the LAN pairing token.');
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
 * not offer one. A pairing subprotocol is not a client token. An empty token
 * is still an attempt to authenticate.
 */
export function tokenFromProtocols(protocols: readonly string[]) {
  for (const protocol of protocols) {
    if (protocol.startsWith(devtoolsPairProtocolPrefix)) {
      continue;
    }

    if (protocol.startsWith(devtoolsClientProtocolPrefix)) {
      return protocol.slice(devtoolsClientProtocolPrefix.length);
    }
  }

  return undefined;
}

/**
 * The pairing token carried by a tab subprotocol, or `undefined` when the tab
 * did not offer one. An empty token is still an attempt to pair.
 */
export function pairTokenFromProtocols(protocols: readonly string[]) {
  for (const protocol of protocols) {
    if (protocol.startsWith(devtoolsPairProtocolPrefix)) {
      return protocol.slice(devtoolsPairProtocolPrefix.length);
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

type OriginKind = 'loopback' | 'configured' | 'lan';

function reject(status: 401 | 403, reason: string): DevtoolsAuthDecision {
  return { ok: false, status, reason };
}

function classifyOrigin(origin: string, input: Parameters<typeof authorizeDevtoolsUpgrade>[0]): OriginKind | undefined {
  const scheme = input.encrypted ? 'https' : 'http';

  if (loopbackOrigins(scheme, input.port).includes(origin)) {
    return 'loopback';
  }

  const configured = canonicalOrigin(input.configuredOrigin);

  if (configured && configured === origin) {
    return 'configured';
  }

  if (input.allowLanTabs && lanOrigin(origin, scheme, input.port, input.allowedHosts, input.lanHosts ?? [])) {
    return 'lan';
  }

  return undefined;
}

function loopbackOrigins(scheme: 'http' | 'https', port: number) {
  return ['localhost', '127.0.0.1', '[::1]'].map((host) => originFor(scheme, host, port));
}

function lanOrigin(
  origin: string,
  scheme: 'http' | 'https',
  port: number,
  allowedHosts: true | readonly string[] | undefined,
  lanHosts: readonly string[]
) {
  let url: URL;

  try {
    url = new URL(origin);
  } catch {
    return false;
  }

  if (url.protocol !== `${scheme}:`) {
    return false;
  }

  const originPort = url.port === '' ? (scheme === 'https' ? 443 : 80) : Number(url.port);

  if (originPort !== port) {
    return false;
  }

  return hostAllowed(url.hostname, allowedHosts, lanHosts);
}

function hostAllowed(hostname: string, allowedHosts: true | readonly string[] | undefined, lanHosts: readonly string[]) {
  const host = hostname.toLowerCase();

  if (lanHosts.some((candidate) => candidate.toLowerCase() === host)) {
    return true;
  }

  if (allowedHosts === true) {
    return true;
  }

  for (const allowed of allowedHosts ?? []) {
    const pattern = allowed.trim().toLowerCase();

    if (!pattern) {
      continue;
    }

    if (pattern === host) {
      return true;
    }

    if (pattern.startsWith('.') && (pattern.slice(1) === host || host.endsWith(pattern))) {
      return true;
    }
  }

  return false;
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

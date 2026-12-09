import { expect, it } from 'vitest';
import { devtoolsClientProtocolPrefix } from '../../../scripts/paint-devtools/limits.mjs';
import { authorizeDevtoolsUpgrade, devtoolsAuthCloseCode, isLoopbackAddress, parseWebSocketProtocols } from './devtoolsAuth';

const token = 'ab'.repeat(32);

function decide(overrides: Partial<Parameters<typeof authorizeDevtoolsUpgrade>[0]> = {}) {
  return authorizeDevtoolsUpgrade({
    originHeader: undefined,
    hostHeader: '127.0.0.1:3030',
    encrypted: false,
    configuredOrigin: undefined,
    remoteAddress: '127.0.0.1',
    protocols: [],
    token,
    allowLanTabs: false,
    ...overrides
  });
}

it('accepts a loopback client with the token and rejects the other client cases', () => {
  expect(decide({ protocols: [`${devtoolsClientProtocolPrefix}${token}`] })).toEqual({ ok: true, role: 'client' });
  expect(decide({
    protocols: [`${devtoolsClientProtocolPrefix}nope`],
    remoteAddress: '192.168.1.20'
  })).toMatchObject({ ok: false, code: devtoolsAuthCloseCode, reason: expect.stringMatching(/token/) });
  expect(decide({
    protocols: [`${devtoolsClientProtocolPrefix}${token}`],
    remoteAddress: '192.168.1.20'
  })).toMatchObject({ ok: false, reason: expect.stringMatching(/local machine/) });
});

it('accepts a same-origin loopback tab and rejects a foreign origin', () => {
  expect(decide({ originHeader: 'http://127.0.0.1:3030' })).toEqual({ ok: true, role: 'tab' });
  expect(decide({ originHeader: 'https://evil.example' })).toMatchObject({
    ok: false,
    code: devtoolsAuthCloseCode,
    reason: expect.stringMatching(/Origin/)
  });
  expect(decide()).toMatchObject({ ok: false, reason: expect.stringMatching(/token|Origin/) });
});

it('allows a LAN tab only when opted in, including Vite server.origin', () => {
  const lan = { remoteAddress: '192.168.1.40', originHeader: 'http://192.168.1.8:3030', hostHeader: '192.168.1.8:3030' };
  expect(decide(lan)).toMatchObject({ ok: false, reason: expect.stringMatching(/PAINT_DEVTOOLS_LAN/) });
  expect(decide({ ...lan, allowLanTabs: true })).toEqual({ ok: true, role: 'tab' });
  expect(decide({
    remoteAddress: '::ffff:127.0.0.1',
    originHeader: 'http://localhost:3030',
    configuredOrigin: 'http://localhost:3030'
  })).toEqual({ ok: true, role: 'tab' });
});

it('recognizes loopback addresses and protocol lists', () => {
  expect(isLoopbackAddress('::1')).toBe(true);
  expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
  expect(isLoopbackAddress('192.168.0.2')).toBe(false);
  expect(isLoopbackAddress(undefined)).toBe(false);
  expect(parseWebSocketProtocols('paint-devtools.abc, other')).toEqual(['paint-devtools.abc', 'other']);
});

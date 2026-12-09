import { expect, it } from 'vitest';
import { devtoolsClientProtocolPrefix, devtoolsInstanceProtocolPrefix } from '../../../scripts/paint-devtools/limits.mjs';
import { authorizeDevtoolsUpgrade, instanceFromProtocols, isLoopbackAddress, parseWebSocketProtocols } from './devtoolsAuth';

const token = 'ab'.repeat(32);
const instance = 'ef'.repeat(16);

function decide(overrides: Partial<Parameters<typeof authorizeDevtoolsUpgrade>[0]> = {}) {
  return authorizeDevtoolsUpgrade({
    originHeader: undefined,
    encrypted: false,
    port: 3030,
    configuredOrigin: undefined,
    remoteAddress: '127.0.0.1',
    protocols: [],
    token,
    instance,
    ...overrides
  });
}

function clientProtocols(presentedToken = token, presentedInstance = instance) {
  return [`${devtoolsClientProtocolPrefix}${presentedToken}`, `${devtoolsInstanceProtocolPrefix}${presentedInstance}`];
}

it('accepts a loopback client with the token and instance, and rejects the other client cases', () => {
  expect(decide({ protocols: clientProtocols() })).toEqual({ ok: true, role: 'client' });
  expect(decide({
    protocols: clientProtocols('nope'),
    remoteAddress: '192.168.1.20'
  })).toMatchObject({ ok: false, status: 401, reason: expect.stringMatching(/token/) });
  expect(decide({
    protocols: clientProtocols(token, 'nope')
  })).toMatchObject({ ok: false, status: 401, reason: expect.stringMatching(/instance/) });
  expect(decide({
    protocols: [`${devtoolsClientProtocolPrefix}${token}`]
  })).toMatchObject({ ok: false, status: 401, reason: expect.stringMatching(/instance/) });
  expect(decide({
    protocols: clientProtocols(),
    remoteAddress: '192.168.1.20'
  })).toMatchObject({ ok: false, status: 403, reason: expect.stringMatching(/local machine/) });
});

it('rejects an invalid client token even when Origin is trusted', () => {
  expect(decide({
    originHeader: 'http://127.0.0.1:3030',
    protocols: clientProtocols('nope')
  })).toMatchObject({ ok: false, status: 401, reason: expect.stringMatching(/token/) });
});

it('accepts loopback origins and rejects a DNS-rebind origin', () => {
  expect(decide({ originHeader: 'http://127.0.0.1:3030' })).toEqual({ ok: true, role: 'tab' });
  expect(decide({ originHeader: 'http://localhost:3030' })).toEqual({ ok: true, role: 'tab' });
  expect(decide({ originHeader: 'http://[::1]:3030', remoteAddress: '::1' })).toEqual({ ok: true, role: 'tab' });
  expect(decide({ originHeader: 'https://localhost:3030', encrypted: true })).toEqual({ ok: true, role: 'tab' });
  expect(decide({ originHeader: 'http://127.0.0.1:9999' })).toMatchObject({ ok: false, status: 403 });
  expect(decide({ originHeader: 'https://evil.example' })).toMatchObject({
    ok: false,
    status: 403,
    reason: expect.stringMatching(/Origin/)
  });
  expect(decide({ originHeader: 'http://evil.test:3030', remoteAddress: '127.0.0.1' })).toMatchObject({
    ok: false,
    status: 403,
    reason: expect.stringMatching(/Origin/)
  });
  expect(decide()).toMatchObject({ ok: false, status: 403, reason: expect.stringMatching(/token|Origin/) });
});

it('accepts Vite server.origin for a loopback tab and rejects a remote peer', () => {
  expect(decide({
    remoteAddress: '::ffff:127.0.0.1',
    originHeader: 'https://paint.example',
    configuredOrigin: 'https://paint.example'
  })).toEqual({ ok: true, role: 'tab' });
  expect(decide({
    remoteAddress: '192.168.1.40',
    originHeader: 'http://localhost:3030'
  })).toMatchObject({ ok: false, status: 403, reason: expect.stringMatching(/local machine/) });
  expect(decide({
    remoteAddress: '192.168.1.40',
    originHeader: 'https://paint.example',
    configuredOrigin: 'https://paint.example'
  })).toMatchObject({ ok: false, status: 403, reason: expect.stringMatching(/local machine/) });
});

it('recognizes loopback addresses and protocol lists', () => {
  expect(isLoopbackAddress('::1')).toBe(true);
  expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
  expect(isLoopbackAddress('192.168.0.2')).toBe(false);
  expect(isLoopbackAddress(undefined)).toBe(false);
  expect(parseWebSocketProtocols('paint-devtools.abc, paint-devtools-instance.def')).toEqual([
    'paint-devtools.abc',
    'paint-devtools-instance.def'
  ]);
  expect(instanceFromProtocols(clientProtocols())).toBe(instance);
});

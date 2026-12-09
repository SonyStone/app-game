import { expect, it } from 'vitest';
import { devtoolsClientProtocolPrefix, devtoolsPairProtocolPrefix } from '../../../scripts/paint-devtools/limits.mjs';
import { authorizeDevtoolsUpgrade, isLoopbackAddress, parseWebSocketProtocols } from './devtoolsAuth';

const token = 'ab'.repeat(32);
const pairToken = 'cd'.repeat(32);

function decide(overrides: Partial<Parameters<typeof authorizeDevtoolsUpgrade>[0]> = {}) {
  return authorizeDevtoolsUpgrade({
    originHeader: undefined,
    encrypted: false,
    port: 3030,
    configuredOrigin: undefined,
    allowedHosts: [],
    lanHosts: [],
    remoteAddress: '127.0.0.1',
    protocols: [],
    token,
    pairToken,
    allowLanTabs: false,
    ...overrides
  });
}

it('accepts a loopback client with the token and rejects the other client cases', () => {
  expect(decide({ protocols: [`${devtoolsClientProtocolPrefix}${token}`] })).toEqual({ ok: true, role: 'client' });
  expect(decide({
    protocols: [`${devtoolsClientProtocolPrefix}nope`],
    remoteAddress: '192.168.1.20'
  })).toMatchObject({ ok: false, status: 401, reason: expect.stringMatching(/token/) });
  expect(decide({
    protocols: [`${devtoolsClientProtocolPrefix}${token}`],
    remoteAddress: '192.168.1.20'
  })).toMatchObject({ ok: false, status: 403, reason: expect.stringMatching(/local machine/) });
});

it('rejects an invalid client token even when Origin is trusted', () => {
  expect(decide({
    originHeader: 'http://127.0.0.1:3030',
    protocols: [`${devtoolsClientProtocolPrefix}nope`]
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
  // Host is not an input. A matching attacker origin and host still fails on loopback.
  expect(decide({ originHeader: 'http://evil.test:3030', remoteAddress: '127.0.0.1' })).toMatchObject({
    ok: false,
    status: 403,
    reason: expect.stringMatching(/Origin/)
  });
  expect(decide()).toMatchObject({ ok: false, status: 403, reason: expect.stringMatching(/token|Origin/) });
});

it('accepts Vite server.origin for a loopback tab', () => {
  expect(decide({
    remoteAddress: '::ffff:127.0.0.1',
    originHeader: 'https://paint.example',
    configuredOrigin: 'https://paint.example'
  })).toEqual({ ok: true, role: 'tab' });
});

it('requires a pairing token for LAN tabs and ignores it for loopback', () => {
  const lan = {
    remoteAddress: '192.168.1.40',
    originHeader: 'http://192.168.1.8:3030',
    allowLanTabs: true,
    lanHosts: ['192.168.1.8']
  };
  expect(decide({ ...lan, allowLanTabs: false })).toMatchObject({
    ok: false,
    status: 403,
    reason: expect.stringMatching(/Origin/)
  });
  expect(decide(lan)).toMatchObject({ ok: false, status: 403, reason: expect.stringMatching(/pairing/) });
  expect(decide({ ...lan, protocols: [`${devtoolsPairProtocolPrefix}nope`] })).toMatchObject({
    ok: false,
    status: 401,
    reason: expect.stringMatching(/pairing/)
  });
  expect(decide({ ...lan, protocols: [`${devtoolsPairProtocolPrefix}${pairToken}`] })).toEqual({ ok: true, role: 'tab' });
  expect(decide({
    remoteAddress: '192.168.1.40',
    originHeader: 'http://tablet.local:3030',
    allowLanTabs: true,
    allowedHosts: ['.local'],
    protocols: [`${devtoolsPairProtocolPrefix}${pairToken}`]
  })).toEqual({ ok: true, role: 'tab' });
  expect(decide({
    remoteAddress: '192.168.1.40',
    originHeader: 'http://localhost:3030',
    allowLanTabs: false
  })).toMatchObject({ ok: false, status: 403, reason: expect.stringMatching(/PAINT_DEVTOOLS_LAN/) });
});

it('does not let a loopback peer use a LAN origin, even with the pairing token', () => {
  expect(decide({
    remoteAddress: '127.0.0.1',
    originHeader: 'http://192.168.1.8:3030',
    allowLanTabs: true,
    lanHosts: ['192.168.1.8'],
    protocols: [`${devtoolsPairProtocolPrefix}${pairToken}`]
  })).toMatchObject({ ok: false, status: 403, reason: expect.stringMatching(/Origin/) });
  expect(decide({
    remoteAddress: '127.0.0.1',
    originHeader: 'http://evil.test:3030',
    allowLanTabs: true,
    allowedHosts: ['evil.test'],
    protocols: [`${devtoolsPairProtocolPrefix}${pairToken}`]
  })).toMatchObject({ ok: false, status: 403 });
});

it('recognizes loopback addresses and protocol lists', () => {
  expect(isLoopbackAddress('::1')).toBe(true);
  expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
  expect(isLoopbackAddress('192.168.0.2')).toBe(false);
  expect(isLoopbackAddress(undefined)).toBe(false);
  expect(parseWebSocketProtocols('paint-devtools.abc, other')).toEqual(['paint-devtools.abc', 'other']);
});

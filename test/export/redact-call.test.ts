import { expect, it } from 'vitest';
import { redactCall } from '../../src/export/redact-call.js';
import { buildMarkdown } from '../../src/export/markdown.js';
import type { Call } from '../../src/model/types.js';

it('keeps relative timing and peer relationships without copying private fields', () => {
  const secret = 'private.example';
  const msg = {
    type: 'request', method: 'INVITE', requestUri: secret, timestamp: 1200,
    rawText: secret, headers: new Map([['Authorization', [secret]]]),
    sdp: { raw: secret }, smmBefore: { rawText: secret },
  };
  const leg = { remoteAddr: secret, callId: secret, messages: [msg], direction: 'ingress' };
  const source = {
    cid: 456789, callingNumber: secret, startTime: 1000, status: 'success',
    legs: [leg, { ...leg, direction: 'egress' }], findings: [{ description: secret }],
  } as unknown as Call;
  const safe = redactCall(source);
  expect(JSON.stringify(safe)).not.toContain(secret);
  expect(buildMarkdown(safe)).not.toContain(secret);
  expect(safe.legs[0].remoteLabel).toBe(safe.legs[1].remoteLabel);
  expect(safe.allMessages[0].timestamp).toBe(200);
  expect(safe.allMessages[0].headers.size).toBe(0);
  expect(msg.headers.get('Authorization')).toEqual([secret]);
});

import { expect, it } from 'vitest';
import { parseLogLine, detectVersion } from '../../src/parser/log-line.js';
import { extractSipMessages } from '../../src/parser/sip-extractor.js';
import { correlateMessages } from '../../src/analysis/correlator.js';

const time = '[2025-04-01 09:12:30,123]';
const prefix = time + '  123 00af com.sonus.sbc.sip <PID 4321> DEBUG (Session.cpp:40) - ';
const context = prefix + '{InviteClient SG(3):abc 0x42 Connected [CID:72]}';
const marker = time + '  124 00b0 ';

it('detects local timestamps with a PID and preserves the session text', () => {
  expect(detectVersion(context)).toBe('v12');
  expect(parseLogLine(context, 1)).toMatchObject({
    version: 'v12', pid: 4321, sequence: 123, hexCounter: '00af',
    timestampRaw: time, source: 'Session.cpp:40', level: 'DEBUG',
    message: expect.stringContaining('[CID:72]'),
  });
});

it('retains a REFER and its split header on a native Ribbon leg', () => {
  const messages = extractSipMessages([
    context, prefix + 'origLen:256 decodedLength:256 decoded', marker, '',
    'REFER sip:peer@example.org SIP/2.0', 'Call-ID: synthetic@example.org',
    'CSeq: 4 REFER', 'X-Test: abc', marker, 'def', 'User-Agent: Test',
    prefix + 'complete',
  ]);
  expect(messages).toHaveLength(1);
  expect(messages[0].headers.get('x-test')).toEqual(['abcdef']);
  expect(messages[0].headers.get('user-agent')).toEqual(['Test']);
  expect(correlateMessages(messages).calls).toMatchObject([{
    cid: 72, legs: [{ direction: 'egress', signalingGroup: 3 }],
  }]);
});

it('groups separate SIP Call-IDs by the same native CID across two legs', () => {
  const messages = extractSipMessages([
    context.replace('InviteClient SG(3)', 'InviteServer SG(1)'),
    'INVITE sip:in@example.org SIP/2.0', 'Call-ID: inbound', 'CSeq: 1 INVITE',
    context, 'INVITE sip:out@example.org SIP/2.0', 'Call-ID: outbound', 'CSeq: 1 INVITE',
    prefix + 'done',
  ]);
  expect(correlateMessages(messages).calls).toMatchObject([{
    cid: 72, legs: [{ callId: 'inbound' }, { callId: 'outbound' }],
  }]);
});

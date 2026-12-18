import { expect, it } from 'vitest';
import { extractSipMessages } from '../../src/parser/sip-extractor.js';
import { correlateMessages } from '../../src/analysis/correlator.js';
import { buildLadderEvents } from '../../src/analysis/call.js';
import { runFindings } from '../../src/analysis/findings.js';

function dialog() {
  const starts = [
    'INVITE sip:b@example.org SIP/2.0', 'SIP/2.0 200 OK', 'ACK sip:b@example.org SIP/2.0',
    'BYE sips:a@example.org SIP/2.0', 'SIP/2.0 200 OK',
  ];
  const sequences = ['31 INVITE', '31 INVITE', '31 ACK', '52 BYE', '52 BYE'];
  return extractSipMessages(starts.flatMap((start, i) => [
    `[2025-01-02 00:00:0${i},000]  123 000a com.sonus.sbc.sip <PID 42> INFO (Session.cpp:1) - ` +
      (i < 2 ? '{InviteServer SG(2):ab Connected [CID:51]}' : '{InviteClient SG(3):bc Connected [CID:99]}'),
    start, 'Call-ID: test@example.org', 'CSeq: ' + sequences[i],
    'From: <sip:100@example.org>;tag=' + (i < 3 ? 'left' : 'right'),
    'To: <sip:200@example.org>' + (i === 0 ? '' : ';tag=' + (i < 3 ? 'right' : 'left')),
    'Content-Length: 0', '',
  ]));
}

it('keeps reverse BYE, ACK and the BYE reply on the original leg across stale CIDs', () => {
  const messages = dialog();
  const { calls } = correlateMessages(messages);
  expect(calls).toHaveLength(1);
  expect(calls[0].cid).toBe(51);
  expect(calls[0].legs).toHaveLength(1);
  expect(buildLadderEvents(calls[0]).map(e => e.label)).toEqual([
    'INVITE', '200 OK', 'ACK', 'BYE', '200 OK (BYE)',
  ]);
  expect(messages[3].cid).toBe(99);
  expect(runFindings(calls[0]).some(f => f.ruleId === 'bye-not-observed')).toBe(false);
});

it('does not move a different dialog with incompatible tags', () => {
  const messages = dialog();
  for (const m of messages.slice(3)) m.headers.set('to', ['<sip:300@example.org>;tag=other']);
  expect(correlateMessages(messages).calls.map(c => c.cid)).toEqual([51, 99]);
});

it('distinguishes a missing request from a missing teardown', () => {
  const messages = dialog();
  for (const reply of [false, true]) {
    const subset = messages.filter((_, i) => i < 3 || (reply && i === 4));
    const [call] = correlateMessages(subset).calls;
    const finding = runFindings(call).find(f => f.ruleId === 'bye-not-observed');
    expect(finding?.description).toContain(reply ? 'reply to BYE' : 'before hangup');
  }
});

it('a 200 to BYE alone does not imply a successful setup', () => {
  expect(correlateMessages(dialog().slice(3)).calls[0].status).not.toBe('success');
});

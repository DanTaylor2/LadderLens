import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { extractSipMessages } from '../../src/parser/sip-extractor.js';
import { correlateMessages } from '../../src/analysis/correlator.js';
import { diagnose } from '../../src/analysis/diagnosis.js';
import type { SipMessage } from '../../src/model/types.js';

function fixture() {
  const log = readFileSync('test/fixtures/webui-v11-single-leg-404.log', 'utf8');
  return extractSipMessages(log.split('\n'));
}

function sample() {
  const call = correlateMessages(fixture()).calls.find(c => c.cid === 118)!;
  const leg = call.legs[0];
  const invite = leg.messages.find(m => m.method === 'INVITE')!;
  const response = leg.messages.find(m => m.statusCode === 404)!;
  const ack = leg.messages.find(m => m.method === 'ACK')!;
  return { call, leg, invite, response, ack };
}

function sequence(message: SipMessage, value: string) {
  return { ...message, headers: new Map(message.headers).set('cseq', [value]) };
}

it('explains the initial CSeq 102 rejection and links its evidence', () => {
  const { call, response } = sample();
  const [note] = diagnose(call);
  expect(note.title).toContain('404');
  expect(note.evidence[0]).toBe(response);
  expect(note.check).toContain('Request-URI');
});

it('does not treat a successful CANCEL as an answered call', () => {
  const messages = fixture();
  const failure = messages.find(m => m.statusCode === 404)!;
  failure.statusCode = 487;
  messages.unshift({ ...sequence(failure, '102 CANCEL'), id: 'cancel-ok', statusCode: 200 });
  const call = correlateMessages(messages).calls.find(c => c.cid === 118)!;
  expect(call.status).toBe('failed');
  expect(call.finalResponseCode).toBe(487);
});

it('matches ACK by dialog, sequence and To tag', () => {
  const { call, leg, invite, response, ack } = sample();
  response.statusCode = 200;
  leg.messages = [invite, response, sequence(ack, '103 ACK')];
  expect(diagnose(call)[0].kind).toBe('ack');
  leg.messages.push(ack);
  expect(diagnose(call)).toEqual([]);
});

it('ignores a challenge after a successful authenticated retry', () => {
  const { call, leg, invite, response, ack } = sample();
  leg.messages = [invite, { ...response, statusCode: 401 }, sequence(invite, '103 INVITE'),
    { ...sequence(response, '103 INVITE'), statusCode: 200 }, sequence(ack, '103 ACK')];
  expect(diagnose(call)).toEqual([]);
});

it('distinguishes early SDP from proof of audio and flags an incomplete capture', () => {
  const { call, leg, invite, response } = sample();
  leg.messages = [invite, { ...response, statusCode: 183, sdp: { media: [], raw: '' } }];
  expect(diagnose(call).map(n => n.kind)).toEqual(['incomplete', 'early']);
  call.isOptions = true;
  expect(diagnose(call)).toEqual([]);
});

it('links both rejections and identifies a translated destination', () => {
  const { call, leg, invite, response } = sample();
  const downstream = { ...response, id: 'remote', direction: 'received' as const };
  call.legs.push({ ...leg, direction: 'egress', remoteLabel: 'CUCM',
    messages: [{ ...invite, requestUri: 'sip:123@example.org' }, downstream] });
  const [failure] = diagnose(call);
  expect(failure.detail).toContain('CUCM');
  expect(failure.evidence).toEqual([downstream, response]);
  expect(diagnose(call).some(n => n.kind === 'translation')).toBe(true);
});

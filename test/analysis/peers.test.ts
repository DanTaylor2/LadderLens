import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { getParticipants, buildLadderEvents } from '../../src/analysis/call.js';
import { correlateMessages } from '../../src/analysis/correlator.js';
import { extractSipMessages } from '../../src/parser/sip-extractor.js';
import { peerIndex } from '../../src/ui/peers.js';

function fixture(name: string) {
  return extractSipMessages(readFileSync('test/fixtures/' + name + '.log', 'utf8').split(/\r?\n/));
}

it('links the initial server session to the adjacent modified and wire INVITEs', () => {
  const { calls } = correlateMessages(fixture('webui-v13-two-leg-success'));
  expect(calls).toHaveLength(1);
  const call = calls[0];
  expect(getParticipants(call).map(p => p.addr)).toEqual(['52.114.148.0', undefined, '203.0.113.10']);
  expect(buildLadderEvents(call).map(e => [e.fromCol, e.toCol])).toEqual([[0, 1], [1, 2]]);
});

it('keeps arrows on both visible lifelines for an egress-only trace', () => {
  const call = correlateMessages(fixture('webui-v13-two-leg-success')).calls[0];
  const leg = call.legs.find(l => l.direction === 'egress')!;
  call.legs = [leg];
  leg.messages.push({ ...leg.messages[0], direction: 'received', type: 'response', statusCode: 200 });
  expect(getParticipants(call)).toHaveLength(2);
  expect(buildLadderEvents(call).map(e => [e.fromCol, e.toCol])).toEqual([[0, 1], [1, 0]]);
});

it('recovers From and To on a partial capture without claiming a complete call', () => {
  const messages = fixture('webui-v11-single-leg-404').filter(m => m.method !== 'INVITE');
  const response = messages.find(m => m.type === 'response')!;
  response.statusCode = 200;
  const { calls } = correlateMessages(messages);
  expect(calls[0]).toMatchObject({
    status: 'partial', callingNumber: '+15551001001', calledNumber: '+15552002002',
  });
});

it('supports multiple IPs per peer and normalises IPv6', () => {
  const index = peerIndex([{ name: 'Office', addresses: ['192.0.2.5', '2001:db8:0::1'] }]);
  expect(index.get('192.0.2.5')).toBe('Office');
  expect(index.get('2001:db8::1')).toBe('Office');
  expect(index.get('192.0.2.50')).toBeUndefined();
});

it('rejects duplicate and malformed peer addresses', () => {
  expect(() => peerIndex([{ name: 'A', addresses: ['::1', '0::1'] }])).toThrow();
  expect(() => peerIndex([{ name: 'B', addresses: ['192.0.2.999'] }])).toThrow();
});

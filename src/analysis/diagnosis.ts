import type { Call, SipMessage } from '../model/types.js';
import { extractPhoneNumber } from '../parser/sip-parser.js';
import { setupAttempts, setupResult } from './setup.js';

const guidance: Record<number, [string, string]> = {
  401: ['Authentication requested', 'Look for a retry with Authorization and verify the realm.'],
  403: ['Request refused', 'Check caller ID, asserted identity and outbound routing permissions.'],
  404: ['Destination not found', 'Compare the dialled number with the outgoing Request-URI and destination dial plan.'],
  407: ['Proxy authentication requested', 'Look for a retry with Proxy-Authorization and verify the proxy realm.'],
  408: ['Request timed out', 'Check the next hop for delivery, retransmissions and delayed replies.'],
  480: ['Temporarily unavailable', 'Check endpoint registration and availability at the time of the call.'],
  484: ['Incomplete address', 'Check number length and prefix translation.'],
  486: ['Destination busy', 'Check concurrent calls and busy forwarding.'],
  487: ['Request terminated', 'Look for an earlier CANCEL or a different branch answering.'],
  488: ['Offer rejected', 'Compare SDP codecs, encryption requirements and media profiles on both legs.'],
  500: ['Server error', 'Correlate the timestamp and Call-ID with server logs.'],
  502: ['Bad gateway', 'Inspect the downstream response at the gateway.'],
  503: ['Service unavailable', 'Check trunk capacity, maintenance and any Retry-After header.'],
  504: ['Gateway timeout', 'Check downstream reachability and the gateway timer.'],
  603: ['Call declined', 'Check rejection policies and the destination response.'],
};

export interface Diagnosis {
  kind: 'failure' | 'incomplete' | 'ack' | 'early' | 'translation';
  title: string;
  detail: string;
  check: string;
  evidence: SipMessage[];
}

export function diagnose(call: Call): Diagnosis[] {
  if (call.isOptions) return [];
  const attempts = setupAttempts(call.legs);
  const result = setupResult(attempts);
  const notes: Diagnosis[] = [];
  const code = result?.statusCode;
  if (result && code && code >= 300) {
    // Prefer a matching response seen arriving before the SBC relayed it.
    const source = attempts.find(a => a.leg.direction === 'egress' && a.final &&
      a.final.statusCode === code && a.final.timestamp <= result.timestamp)
      ?? attempts.find(a => a.final === result)!;
    const { leg, final } = source;
    const peer = leg.remoteLabel || 'peer';
    const location = leg.direction === 'egress'
      ? 'Check the path to ' + peer + ' first. The peer may have relayed the response.'
      : 'Only the caller-facing rejection is confirmed. Check SBC routing and downstream logs.';
    const [reason, check] = guidance[code] ?? (code < 400
      ? ['Redirection', 'Check the Contact target and follow-up INVITE.']
      : ['INVITE rejected', 'Inspect the Reason header and compare the two call legs.']);
    notes.push({
      kind: 'failure', title: code + ' · ' + reason,
      detail: 'INVITE · ' + leg.direction + ' SG ' + leg.signalingGroup + ' · ' + location,
      check, evidence: final === result ? [result] : [final!, result],
    });
  }

  for (const { leg, invite, final, ack, early } of attempts) {
    const side = leg.direction + ' SG ' + leg.signalingGroup;
    if (!final) notes.push({
      kind: 'incomplete', title: 'Incomplete setup · ' + side,
      detail: 'No matching final INVITE response was captured.',
      check: 'Check the capture window and Call-ID before investigating a timeout.',
      evidence: [invite],
    });
    if (final && !ack) notes.push({
      kind: 'ack', title: 'ACK not observed · ' + side,
      detail: 'The final INVITE response has no matching ACK in this capture.',
      check: 'Check for a truncated trace, repeated final responses and the Contact route.',
      evidence: [final],
    });
    if (early) notes.push({
      kind: 'early', title: 'Early media signalled · ' + side,
      detail: early.statusCode + ' includes SDP. The trace cannot confirm audible ringback.',
      check: 'For silent ringback, compare provisional SDP across legs and verify RTP flow.',
      evidence: [early],
    });
  }

  const incoming = attempts.find(a => a.leg.direction === 'ingress')?.invite;
  const outgoing = attempts.find(a => a.leg.direction === 'egress')?.invite;
  const before = extractPhoneNumber(incoming?.requestUri ?? '');
  const after = extractPhoneNumber(outgoing?.requestUri ?? '');
  if (incoming && outgoing && before && after && before !== after) notes.push({
    kind: 'translation', title: 'Called number changed',
    detail: 'Request-URI changed from ' + before + ' to ' + after + ' across the SBC.',
    check: 'Confirm the translation matches the destination dial plan.',
    evidence: [incoming, outgoing],
  });
  return notes;
}

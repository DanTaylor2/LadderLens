import type { CallLeg, SipMessage } from '../model/types.js';
import { getCallId, getCSeq, getToTag } from '../parser/sip-parser.js';

export function setupAttempt(leg: CallLeg) {
  // Initial requests have no To tag. Authentication retries may advance CSeq.
  const requests = leg.messages.filter(m => m.type === 'request' &&
    m.method === 'INVITE' && !getToTag(m.headers));
  const latest = requests.at(-1);
  if (!latest) return;
  const seq = getCSeq(latest.headers)?.seq;
  const id = getCallId(latest.headers);
  // Keep the first transmission for timing even when the INVITE was repeated.
  const invite = requests.find(m => getCallId(m.headers) === id &&
    getCSeq(m.headers)?.seq === seq) ?? latest;
  const related = leg.messages.filter(m => {
    const cseq = getCSeq(m.headers);
    return Number.isFinite(seq) && cseq?.seq === seq && id &&
      getCallId(m.headers) === id && m.timestamp >= invite.timestamp;
  });
  const responses = related.filter(m => m.type === 'response' &&
    getCSeq(m.headers)?.method === 'INVITE');
  const finals = responses.filter(m => (m.statusCode ?? 0) >= 200);
  const final = finals.find(m => m.statusCode! < 300) ?? finals.at(-1);
  const ack = final && related.find(m => m.method === 'ACK' && m.type === 'request' &&
    getCSeq(m.headers)?.method === 'ACK' && m.timestamp >= final.timestamp && getToTag(m.headers) === getToTag(final.headers));
  const early = responses.find(m => (m.statusCode === 180 || m.statusCode === 183) && m.sdp);
  return { leg, invite, final, ack, early, responses };
}

export function setupAttempts(legs: CallLeg[]) {
  return legs.map(setupAttempt).filter(a => a !== undefined);
}

// Prefer the outcome presented to the caller when the two sides disagree.
export function setupResult(attempts: ReturnType<typeof setupAttempts>): SipMessage | undefined {
  return attempts.find(a => a.leg.direction === 'ingress')?.final ??
    attempts.find(a => a.final)?.final;
}

/**
 * Call model utilities — helpers for working with Call objects.
 */

import type { Call, SipMessage, CallLeg } from '../model/types.js';
import { formatTime, formatRelativeTime } from '../parser/timestamp.js';
import { getCSeq } from '../parser/sip-parser.js';

/**
 * Get a human-readable summary string for a call.
 */
export function callSummary(call: Call): string {
  const from = call.callingNumber ?? 'Unknown';
  const to = call.calledNumber ?? 'Unknown';
  const time = formatTime(call.startTime);
  const dur = call.duration !== undefined ? ` (${formatRelativeTime(call.duration)})` : '';
  const status = call.status === 'success' ? '200 OK' :
    call.status === 'failed' ? `${call.finalResponseCode ?? 'Error'}` :
    call.status;
  return `${time} ${from} → ${to} [${status}]${dur}`;
}

// A missing leg removes its column. Use this order for labels and arrows.
function columns(call: Call): (CallLeg | null)[] {
  return [
    ...call.legs.filter(l => l.direction === 'ingress'),
    null, // SBC
    ...call.legs.filter(l => l.direction === 'egress'),
  ];
}

export function getParticipants(call: Call): { label: string; addr?: string }[] {
  return columns(call).map(leg => leg ? {
    label: leg.remoteLabel ?? leg.remoteAddr ?? `SG(${leg.signalingGroup})`,
    addr: leg.remoteAddr,
  } : { label: 'Ribbon SBC' });
}

/**
 * Build a time-ordered sequence of events for the ladder diagram.
 * Each event is a message with its leg assignment.
 */
export interface LadderEvent {
  message: SipMessage;
  leg: CallLeg;
  legIndex: number;
  /** Column index of the sender */
  fromCol: number;
  /** Column index of the receiver */
  toCol: number;
  /** Label to show on the arrow */
  label: string;
  /** Relative time from call start */
  relativeTime: number;
}

export function buildLadderEvents(call: Call): LadderEvent[] {
  const events: LadderEvent[] = [];
  const layout = columns(call);
  const sbc = layout.indexOf(null);

  for (const [legIndex, leg] of call.legs.entries()) {
    const peer = layout.indexOf(leg);
    for (const msg of leg.messages) {
      const fromCol = msg.direction === 'sent' ? sbc : peer;
      const toCol = msg.direction === 'sent' ? peer : sbc;

      const label = msg.type === 'request'
        ? msg.method ?? '?'
        : `${msg.statusCode} ${msg.reasonPhrase ?? ''}`.trim();

      const isByeReply = msg.type === 'response' && msg.headers && getCSeq(msg.headers)?.method === 'BYE';

      events.push({
        message: msg,
        leg,
        legIndex,
        fromCol,
        toCol,
        label: isByeReply ? label + ' (BYE)' : label,
        relativeTime: msg.timestamp - call.startTime,
      });
    }
  }

  events.sort((a, b) => {
    // Same leg, same CSeq transaction: a request always precedes its
    // provisional responses.  The SBC can log the auto-generated 100 Trying
    // wire copy before the inbound INVITE wire copy even though the INVITE
    // arrived first.  We restrict this to matching CSeq seq numbers so a BYE
    // (request) doesn't get pulled before an earlier transaction's 1xx.
    if (a.leg === b.leg) {
      const aIsReq = a.message.type === 'request';
      const bIsReq = b.message.type === 'request';
      const aIs1xx = a.message.type === 'response' && a.message.statusCode !== undefined && a.message.statusCode < 200;
      const bIs1xx = b.message.type === 'response' && b.message.statusCode !== undefined && b.message.statusCode < 200;
      if ((aIsReq && bIs1xx) || (bIsReq && aIs1xx)) {
        const aCSeq = getCSeq(a.message.headers);
        const bCSeq = getCSeq(b.message.headers);
        if (aCSeq && bCSeq && aCSeq.seq === bCSeq.seq) {
          if (aIsReq && bIs1xx) return -1;
          if (bIsReq && aIs1xx) return 1;
        }
      }
    }
    return a.message.timestamp - b.message.timestamp;
  });
  return events;
}

/** Keep synthetic selection keys out of the UI and reports. */
export function callLabel(call: Call): string {
  return call.cid < 0 ? `SIP group ${-call.cid}` : `CID:${call.cid}`;
}

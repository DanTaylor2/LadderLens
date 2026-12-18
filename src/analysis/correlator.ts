/**
 * Call correlator — groups parsed SIP messages into calls by CID.
 *
 * Primary correlation key: CID (Conference/Call ID) from Ribbon SBC log context.
 * Within each CID:
 *   - InviteServer messages → ingress leg
 *   - InviteClient messages → egress leg
 *   - Each leg has its own SIP Call-ID (B2BUA)
 *
 * OPTIONS/REGISTER are grouped separately and hidden by default.
 */

import type { SipMessage, Call, CallLeg, Finding } from '../model/types.js';
import { getCallId, getCSeq, getFromTag, getToTag, extractPhoneNumber } from '../parser/sip-parser.js';

export interface CorrelationResult {
  calls: Call[];
  unmatchedMessages: SipMessage[];
  warnings: string[];
}

const dialogMethods = new Set(['INVITE', 'ACK', 'CANCEL', 'BYE', 'PRACK', 'UPDATE', 'INFO', 'REFER']);

function compatibleTags(anchor: SipMessage, msg: SipMessage): boolean {
  const from = getFromTag(anchor.headers);
  const to = getToTag(anchor.headers);
  const a = getFromTag(msg.headers);
  const b = getToTag(msg.headers);
  // From and To are reversed when the other endpoint sends BYE.
  if (!from || !a) return true;
  if (!to || !b) return from === a || from === b || to === a;
  return (from === a && to === b) || (from === b && to === a);
}

/**
 * Correlate an array of SIP messages into calls.
 */
export function correlateMessages(messages: SipMessage[]): CorrelationResult {
  const warnings: string[] = [];
  const cidGroups = new Map<number, SipMessage[]>();
  const unmatchedMessages: SipMessage[] = [];

  // Prefer the latest setup context. A late BYE may inherit an unrelated
  // session's CID and must not move the original INVITE into that call.
  const setup = new Map<string, SipMessage>();
  const initialSeq = new Map<string, number>();
  const known = new Map<string, Set<number>>();
  for (const msg of messages) {
    const id = getCallId(msg.headers);
    if (!id) continue;
    if (msg.method === 'INVITE' && !getToTag(msg.headers)) {
      const seq = getCSeq(msg.headers)?.seq;
      if (seq !== undefined) initialSeq.set(id, seq);
    }
    if (!msg.cid) continue;
    const method = msg.method ?? getCSeq(msg.headers)?.method;
    if (method === 'OPTIONS' || method === 'REGISTER') continue;
    if (!known.has(id)) known.set(id, new Set());
    known.get(id)!.add(msg.cid);
    if (method !== 'INVITE') continue;
    // A re-INVITE can occur much later, after a CID has been reused.
    if (msg.type === 'request' && getToTag(msg.headers)) continue;
    if (initialSeq.has(id) && getCSeq(msg.headers)?.seq !== initialSeq.get(id)) continue;
    const previous = setup.get(id);
    if (!previous || msg.timestamp >= previous.timestamp) setup.set(id, msg);
  }

  // Preserve the inputs for callers that inspect the original CID.
  messages = messages.map(msg => {
    const id = getCallId(msg.headers);
    if (!id) return msg;
    const method = msg.method ?? getCSeq(msg.headers)?.method;
    if (method === 'OPTIONS' || method === 'REGISTER') return msg;
    const anchor = setup.get(id);
    if (anchor && method && dialogMethods.has(method)) {
      if (!compatibleTags(anchor, msg)) return msg;
      const session = anchor.sessionType;
      const hasLeg = session === 'InviteServer' || session === 'InviteClient';
      return {
        ...msg, cid: anchor.cid,
        sessionType: hasLeg ? session : msg.sessionType,
        signalingGroup: hasLeg ? anchor.signalingGroup ?? msg.signalingGroup : msg.signalingGroup,
      };
    }
    const ids = known.get(id);
    if (!msg.cid && ids?.size === 1) return { ...msg, cid: ids.values().next().value };
    return msg;
  });

  // Some exports have SIP headers but no Ribbon session metadata. Only
  // consider call signalling, never merge peers by phone number or time.
  const fallback = new Map<string, SipMessage[]>();
  const activeIds = new Set<string>();
  for (const msg of messages) {
    if (msg.cid) continue;
    const id = getCallId(msg.headers);
    const method = msg.method ?? getCSeq(msg.headers)?.method;
    if (id && method && dialogMethods.has(method)) activeIds.add(id);
  }

  // Group messages by CID
  for (const msg of messages) {
    if (msg.cid !== undefined && msg.cid !== 0) {
      let group = cidGroups.get(msg.cid);
      if (!group) {
        group = [];
        cidGroups.set(msg.cid, group);
      }
      group.push(msg);
    } else {
      const id = getCallId(msg.headers);
      if (id && activeIds.has(id)) {
        let group = fallback.get(id);
        if (!group) fallback.set(id, group = []);
        group.push(msg);
      } else {
        unmatchedMessages.push(msg);
      }
    }
  }

  // Build calls from CID groups
  const calls: Call[] = [];

  for (const [cid, msgs] of cidGroups) {
    const call = buildCall(cid, msgs, warnings);
    calls.push(call);
  }

  // Ribbon IDs are unsigned. Negative keys are internal selection handles
  // only and must never be written back to the original SIP messages.
  let key = -1;
  for (const group of fallback.values()) {
    calls.push(buildCall(key--, group, warnings));
  }

  // Sort calls by start time
  calls.sort((a, b) => a.startTime - b.startTime);

  return { calls, unmatchedMessages, warnings };
}

function buildCall(cid: number, messages: SipMessage[], warnings: string[]): Call {
  // Sort all messages by timestamp
  messages.sort((a, b) => a.timestamp - b.timestamp);

  // Split into legs by session type
  const ingressMsgs: SipMessage[] = [];
  const egressMsgs: SipMessage[] = [];
  const otherMsgs: SipMessage[] = [];

  if (cid < 0) {
    // A Call-ID identifies one side of the SBC. Keep messages that lack
    // session context together with the INVITE, including its responses.
    const invite = messages.find(m => m.method === 'INVITE');
    const outgoing = invite?.sessionType === 'InviteClient' ||
      (invite?.sessionType !== 'InviteServer' && invite?.direction === 'sent');
    const leg = outgoing ? egressMsgs : ingressMsgs;
    for (const message of messages) leg.push(message);
  } else {
    for (const msg of messages) {
      if (msg.sessionType === 'InviteServer') ingressMsgs.push(msg);
      else if (msg.sessionType === 'InviteClient') egressMsgs.push(msg);
      else otherMsgs.push(msg);
    }
  }

  // Check if this is an OPTIONS session
  const isOptions = ingressMsgs.length === 0 && egressMsgs.length === 0 &&
    messages.some(m => m.method === 'OPTIONS');

  // Build legs
  const legs: CallLeg[] = [];

  if (ingressMsgs.length > 0 || (!isOptions && otherMsgs.length > 0 && egressMsgs.length === 0)) {
    // Use session-typed messages if available, else all untyped messages form a single leg
    const legMsgs = ingressMsgs.length > 0 ? ingressMsgs : otherMsgs;
    const leg = buildLeg('ingress', legMsgs, messages);
    if (leg) legs.push(leg);
  }

  if (egressMsgs.length > 0) {
    const leg = buildLeg('egress', egressMsgs, messages);
    if (leg) legs.push(leg);
  }

  // Extract calling/called numbers from first INVITE (prefer wire copy, fall back to any)
  let callingNumber: string | undefined;
  let calledNumber: string | undefined;
  const firstInvite = messages.find(m => m.method === 'INVITE' && m.smmType === 'wire')
    ?? messages.find(m => m.method === 'INVITE');
  // A partial trace may start with the INVITE response or its ACK.
  // Restrict recovery to setup messages so a reverse BYE cannot flip parties.
  const candidates = firstInvite ? [firstInvite] : legs.flatMap(l => l.messages).filter(m =>
    m.method === 'ACK' || (m.type === 'response' && getCSeq(m.headers)?.method === 'INVITE'));
  const dialog = candidates[0] && getCallId(candidates[0].headers);
  for (const setup of candidates) {
    if (getCallId(setup.headers) !== dialog) continue;
    const fromHeader = setup.headers.get('from')?.[0] ?? setup.headers.get('f')?.[0];
    const toHeader = setup.headers.get('to')?.[0] ?? setup.headers.get('t')?.[0];
    if (fromHeader) callingNumber ??= extractPhoneNumber(fromHeader);
    if (toHeader) calledNumber ??= extractPhoneNumber(toHeader);
    if (!calledNumber && firstInvite?.requestUri) {
      calledNumber = extractPhoneNumber(firstInvite.requestUri);
    }
  }

  // Determine call status
  const allWire = messages.filter(m => m.smmType === 'wire');
  const finalResponses = allWire.filter(m =>
    m.type === 'response' && m.statusCode !== undefined && m.statusCode >= 200 &&
    getCSeq(m.headers)?.method === (isOptions ? 'OPTIONS' : 'INVITE')
  );
  const successResponse = finalResponses.find(m => m.statusCode! >= 200 && m.statusCode! < 300);
  const errorResponse = finalResponses.find(m => m.statusCode! >= 400);

  let status: Call['status'] = 'in-progress';
  let finalResponseCode: number | undefined;

  if (successResponse) {
    status = 'success';
    finalResponseCode = successResponse.statusCode;
  } else if (errorResponse) {
    status = 'failed';
    finalResponseCode = errorResponse.statusCode;
  } else if (allWire.some(m => m.type === 'response' && m.statusCode !== undefined && m.statusCode < 200)) {
    status = 'partial';
  }

  if (!firstInvite && candidates.length) status = 'partial';

  // Derive timing from leg messages when legs exist.  The SBC reuses CID
  // slots, so allMessages may include unrelated OPTIONS sessions from hours
  // earlier.  Leg display messages represent the actual call dialog.
  const timingMsgs = legs.length > 0
    ? legs.flatMap(l => l.messages).sort((a, b) => a.timestamp - b.timestamp)
    : messages;
  const startTime = timingMsgs[0]?.timestamp ?? (messages[0]?.timestamp ?? 0);
  const endTime = timingMsgs[timingMsgs.length - 1]?.timestamp ?? startTime;
  const duration = endTime > startTime ? endTime - startTime : undefined;

  return {
    cid,
    legs,
    callingNumber,
    calledNumber,
    startTime,
    endTime,
    duration,
    status,
    finalResponseCode,
    isOptions,
    allMessages: messages,
    findings: [],
  };
}

function buildLeg(
  direction: 'ingress' | 'egress',
  legMsgs: SipMessage[],
  allMsgs: SipMessage[],
): CallLeg | null {
  if (legMsgs.length === 0) return null;

  // Get the wire copies for this leg
  const wireMsgs = legMsgs.filter(m => m.smmType === 'wire');
  // Also include SMM copies that belong to this leg for reference
  const allLegMsgs = legMsgs;

  // Determine leg properties from first message with enough context
  const firstMsg = legMsgs[0];
  const sg = firstMsg.signalingGroup ?? 0;
  const sessionType = direction === 'ingress' ? 'InviteServer' as const : 'InviteClient' as const;

  // A stray OPTIONS may precede the actual dialog on a recycled CID.
  const invite = wireMsgs.find(m => m.method === 'INVITE');
  let callId = (invite && getCallId(invite.headers)) || '';
  for (const m of wireMsgs) {
    if (callId) break;
    const id = getCallId(m.headers);
    if (id) {
      callId = id;
      break;
    }
  }
  // Fallback to any message on this leg
  if (!callId) {
    for (const m of legMsgs) {
      const id = getCallId(m.headers);
      if (id) {
        callId = id;
        break;
      }
    }
  }

  // Get tags
  let fromTag: string | undefined;
  let toTag: string | undefined;
  for (const m of legMsgs) {
    if (!fromTag) fromTag = getFromTag(m.headers);
    if (!toTag) toTag = getToTag(m.headers);
    if (fromTag && toTag) break;
  }

  // Determine remote address
  let remoteAddr: string | undefined;
  let remoteLabel: string | undefined;
  for (const m of wireMsgs) {
    if (m.transport) {
      if (m.direction === 'received') {
        remoteAddr = m.transport.remoteAddr;
      } else {
        remoteAddr = m.transport.remoteAddr;
      }
      break;
    }
  }

  // IP-based identification is authoritative — check first
  if (remoteAddr) {
    remoteLabel = identifyByIp(remoteAddr);
  }

  // Fall back to User-Agent / Server header from received wire copies.
  // Skip this if IP already identified the peer (IP ranges are definitive;
  // UA/Server headers can leak from the wrong side via SMM or B2BUA).
  if (!remoteLabel) {
    for (const m of wireMsgs) {
      if (m.direction !== 'received') continue;
      const ua = m.headers.get('user-agent')?.[0] ?? m.headers.get('server')?.[0];
      if (!ua) continue;
      // Skip bare protocol identifiers like "SIP/2.0" — not informative
      if (/^SIP\/\d/i.test(ua)) continue;
      if (ua.includes('Microsoft')) remoteLabel = 'Microsoft Teams';
      else if (ua.includes('CUCM') || ua.includes('Cisco')) remoteLabel = 'CUCM';
      else if (ua.includes('Asterisk')) remoteLabel = 'Asterisk';
      else if (ua.includes('SONUS') || ua.includes('Ribbon')) remoteLabel = 'Ribbon SBC';
      else remoteLabel = ua.split('/')[0].trim();
      break;
    }
  }

  // If still no label or the label is the SBC's own identity, use a
  // generic label — "Ribbon SBC" for a remote peer means we picked
  // up the wrong side's headers.
  if (remoteLabel === 'Ribbon SBC') {
    remoteLabel = undefined;
  }
  if (!remoteLabel && remoteAddr) {
    remoteLabel = 'SIP Peer';
  }

  // Build the display message list from wire copies.  The SBC reuses CID
  // slots, so the leg may contain OPTIONS messages from unrelated sessions
  // that inherited the same sessionType via sticky context.  Filter display
  // messages to the leg's SIP Call-ID dialog to exclude strays.
  let displayMsgs = wireMsgs.length > 0 ? [...wireMsgs] : legMsgs;
  if (callId && displayMsgs.length > 0) {
    const dialogMsgs = displayMsgs.filter(m => {
      const id = getCallId(m.headers);
      return !id || id === callId;
    });
    // Only apply the filter if it doesn't empty the list
    if (dialogMsgs.length > 0) {
      displayMsgs = dialogMsgs;
    }
  }

  // Ensure the initial INVITE is always present.  The received
  // INVITE wire copy often has a stale sessionType (e.g. OptionsClient)
  // because the SBC assigns the CID after processing the initial INVITE,
  // so it ends up classified outside the leg's session-typed messages.
  // Match the dialog and exclude in-dialog requests with a To tag.
  if (displayMsgs.length > 0) {
    const expectedDir = direction === 'ingress' ? 'received' : 'sent';
    const isInitialInvite = (m: SipMessage) => {
      if (m.method !== 'INVITE' || m.type !== 'request' || m.direction !== expectedDir) return false;
      return (!callId || getCallId(m.headers) === callId) && !getToTag(m.headers);
    };
    const hasInitialInvite = displayMsgs.some(isInitialInvite);
    if (!hasInitialInvite) {
      // Search legMsgs first (same session type, any smmType), then
      // fall back to allMsgs (the INVITE may lack a session type or
      // be attributed to a different one due to stale CID).
      const invite =
        legMsgs.find(isInitialInvite) ??
        allMsgs.find(isInitialInvite);
      if (invite) {
        displayMsgs = [invite, ...displayMsgs];
      }
    }
  }

  return {
    direction,
    signalingGroup: sg,
    sessionType,
    callId,
    fromTag,
    toTag,
    remoteAddr,
    remoteLabel,
    messages: displayMsgs,
  };
}

/**
 * Identify a remote peer by IP address against known ranges.
 */
function identifyByIp(addr: string): string | undefined {
  // Microsoft Teams / SBC media relay ranges
  if (addr.includes(':') && addr.startsWith('2603:1063:')) return 'Microsoft Teams';
  const parts = addr.split('.').map(Number);
  if (parts.length === 4 && parts[0] === 52) {
    if (parts[1] >= 112 && parts[1] <= 115) return 'Microsoft Teams';
    if (parts[1] >= 122 && parts[1] <= 123) return 'Microsoft Teams';
  }
  return undefined;
}

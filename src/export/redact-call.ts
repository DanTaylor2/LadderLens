import type { Call, SipMessage } from '../model/types.js';

const methods = new Set([
  'INVITE', 'ACK', 'BYE', 'CANCEL', 'OPTIONS', 'REGISTER', 'INFO',
  'PRACK', 'UPDATE', 'SUBSCRIBE', 'NOTIFY', 'REFER', 'MESSAGE', 'PUBLISH',
]);

// Explicit allowlist. Raw text, headers, SDP, findings and SMM links can
// contain arbitrary identifiers, even when the usual SIP fields are masked.
export function redactCall(source: Call): Call {
  const allMessages: SipMessage[] = [];
  const aliases = new Map<string, number>();
  function alias(key: string): number {
    if (!aliases.has(key)) aliases.set(key, aliases.size + 1);
    return aliases.get(key)!;
  }

  const legs = source.legs.map(leg => {
    const signalingGroup = alias('group:' + leg.signalingGroup);
    const peer = leg.remoteAddr || leg.remoteLabel || String(leg.signalingGroup);
    return {
      direction: leg.direction,
      sessionType: leg.sessionType,
      signalingGroup,
      callId: 'dialog-' + alias('dialog:' + leg.callId),
      remoteLabel: 'Peer ' + alias('peer:' + peer),
      messages: leg.messages.map(msg => {
        const safe: SipMessage = {
          id: 'message-' + (allMessages.length + 1),
          type: msg.type,
          method: msg.method && methods.has(msg.method) ? msg.method : undefined,
          statusCode: msg.statusCode,
          direction: msg.direction,
          smmType: msg.smmType,
          timestamp: msg.timestamp - source.startTime,
          signalingGroup,
          headers: new Map(),
          rawHeaders: '', rawBody: '', rawText: '', timestampRaw: '',
          startLine: 0, endLine: 0,
        };
        allMessages.push(safe);
        return safe;
      }),
    };
  });

  return {
    cid: 1, callingNumber: 'Caller', calledNumber: 'Recipient',
    startTime: 0, duration: source.duration, status: source.status,
    finalResponseCode: source.finalResponseCode, isOptions: source.isOptions,
    legs, allMessages, findings: [],
  };
}

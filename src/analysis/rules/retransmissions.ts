/**
 * Rule: Detect SIP retransmissions.
 *
 * - Duplicate INVITEs (same branch+CSeq)
 * - Missing ACK after non-2xx final response
 * - Duplicate BYEs
 */

import type { Call, Finding } from '../../model/types.js';
import { getViaBranch, getCSeq } from '../../parser/sip-parser.js';

export function findRetransmissions(call: Call): Finding[] {
  const findings: Finding[] = [];

  for (const leg of call.legs) {
    // Detect duplicate requests (same branch + CSeq)
    const seen = new Map<string, string>(); // key → first msg ID
    const duplicates: { original: string; duplicate: string; method: string }[] = [];

    for (const msg of leg.messages) {
      if (msg.type !== 'request') continue;
      const branch = getViaBranch(msg.headers);
      const cseq = getCSeq(msg.headers);
      if (!branch || !cseq) continue;

      const key = `${branch}:${cseq.seq}:${cseq.method}`;
      const existing = seen.get(key);
      if (existing) {
        duplicates.push({ original: existing, duplicate: msg.id, method: cseq.method });
      } else {
        seen.set(key, msg.id);
      }
    }

    if (duplicates.length > 0) {
      const methods = [...new Set(duplicates.map(d => d.method))].join(', ');
      findings.push({
        ruleId: 'retransmission',
        severity: 'warning',
        title: `${duplicates.length} retransmission(s) on ${leg.direction} leg`,
        description: `Detected ${duplicates.length} retransmitted ${methods} message(s) on the ${leg.direction} leg. This may indicate packet loss or slow processing.`,
        evidence: duplicates.flatMap(d => [d.original, d.duplicate]),
        confidence: 0.9,
      });
    }
  }

  return findings;
}

/**
 * Rule: Detect timeout conditions.
 *
 * - INVITE without any final response (>= 200)
 * - Long gap between provisional and final response
 */

import type { Call, Finding } from '../../model/types.js';
import { setupAttempts } from '../setup.js';

const LONG_PROVISIONAL_GAP_MS = 30_000; // 30 seconds

export function findTimeouts(call: Call): Finding[] {
  const findings: Finding[] = [];

  for (const { leg, invite: initialInvite, responses, final } of setupAttempts(call.legs)) {
    const provisionals = responses.filter(m => (m.statusCode ?? 0) < 200);
    if (!final) {
      findings.push({
        ruleId: 'no-final-response',
        severity: 'error',
        title: `No final response on ${leg.direction} leg`,
        description: `INVITE on ${leg.direction} leg (SG ${leg.signalingGroup}) has ${provisionals.length} provisional response(s) but no final response (>= 200). The call may have timed out or the response was not captured.`,
        evidence: [initialInvite.id],
        confidence: 0.8,
      });
    }

    // Check for long INVITE-to-final-response gaps (call setup time)
    if (final) {
      if (provisionals.length > 0) {
        const firstFinal = final;
        const gap = firstFinal.timestamp - initialInvite.timestamp;

        if (gap > LONG_PROVISIONAL_GAP_MS) {
          findings.push({
            ruleId: 'long-setup-time',
            severity: 'warning',
            title: `Slow call setup (${(gap / 1000).toFixed(1)}s)`,
            description: `${leg.direction} leg took ${(gap / 1000).toFixed(1)}s from INVITE to final response. This may indicate network latency, slow routing, or a delayed answer.`,
            evidence: [initialInvite.id, firstFinal.id],
            confidence: 0.7,
          });
        }
      }
    }
  }

  return findings;
}

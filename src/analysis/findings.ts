/**
 * Troubleshooting findings engine.
 *
 * Runs registered rules against a call to flag potential issues.
 */

import type { Call, Finding } from '../model/types.js';
import { findErrorResponses } from './rules/error-responses.js';
import { findTimeouts } from './rules/timeouts.js';
import { findRetransmissions } from './rules/retransmissions.js';
import { findMediaIssues } from './rules/media.js';
import { findIdentityIssues } from './rules/identity.js';

import { getCSeq } from '../parser/sip-parser.js';

function findMissingBye(call: Call): Finding[] {
  const findings: Finding[] = [];
  for (const leg of call.legs) {
    const answered = leg.messages.find(m => m.type === 'response' &&
      m.statusCode === 200 && getCSeq(m.headers)?.method === 'INVITE');
    if (!answered || leg.messages.some(m => m.method === 'BYE')) continue;
    const reply = leg.messages.find(m => m.type === 'response' && getCSeq(m.headers)?.method === 'BYE');
    findings.push({
      ruleId: 'bye-not-observed', severity: 'info',
      title: `BYE not captured on ${leg.direction} leg`,
      description: reply
        ? 'A reply to BYE was captured, but the request is missing. Check the log filters and capture window.'
        : 'The call was answered. The capture may end before hangup. Check subsequent logs for the same SIP Call-ID.',
      evidence: [reply?.id ?? answered.id], confidence: 1,
    });
  }
  return findings;
}

export type FindingRule = (call: Call) => Finding[];

const rules: FindingRule[] = [
  findErrorResponses,
  findTimeouts,
  findMissingBye,
  findRetransmissions,
  findMediaIssues,
  findIdentityIssues,
];

/**
 * Run all rules against a call and return findings.
 */
export function runFindings(call: Call): Finding[] {
  const findings: Finding[] = [];
  for (const rule of rules) {
    try {
      findings.push(...rule(call));
    } catch {
      // Rule errors should not break the UI
    }
  }
  // Sort by severity
  const severityOrder = { critical: 0, error: 1, warning: 2, info: 3 };
  findings.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);
  return findings;
}

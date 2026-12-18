import { expect, it } from 'vitest';
import { buildMarkdown } from '../../src/export/markdown.js';
import type { Call } from '../../src/model/types.js';

it('keeps log text inside Markdown fields and flow rows', () => {
  const value = 'a|b\n```\n<img> [label](url)';
  const report = buildMarkdown({
    callingNumber: value, startTime: 0, findings: [],
    legs: [{ direction: 'ingress', callId: value, remoteLabel: value,
      messages: [{ type: 'response', timestamp: 1, reasonPhrase: value }] }],
  } as unknown as Call);
  expect(report).toContain('a&#124;b');
  expect(report.match(/^```$/gm)).toHaveLength(2);
  expect(report).not.toContain('\n<img>');
  expect(report).not.toContain(value);
});

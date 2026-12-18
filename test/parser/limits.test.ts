import { expect, it } from 'vitest';
import { checkLineLength, SipExtractor } from '../../src/parser/sip-extractor.js';

it('bounds both partial and completed log lines', () => {
  checkLineLength(262144);
  expect(() => checkLineLength(262145)).toThrow(/Log line/);
  expect(() => new SipExtractor().processLine('x'.repeat(262145), 1)).toThrow(/Log line/);
});

it('limits accumulated message size even with individually valid lines', () => {
  const parser = new SipExtractor();
  parser.processLine('INVITE sip:test@example.org SIP/2.0', 1);
  const line = 'a'.repeat(262144);
  for (let i = 2; i <= 4; i++) parser.processLine(line, i);
  expect(() => parser.processLine(line, 5)).toThrow(/SIP message/);
});

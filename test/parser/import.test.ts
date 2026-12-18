import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import type { WorkerResponse } from '../../src/worker/worker-protocol.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function parse(file: Blob) {
  const messages: WorkerResponse[] = [];
  const worker = {
    postMessage: (message: WorkerResponse) => messages.push(message),
    onmessage: undefined as undefined | ((event: unknown) => Promise<void>),
  };
  vi.stubGlobal('self', worker);
  await import('../../src/worker/parse-worker.js');
  await worker.onmessage!({ data: { type: 'parse', file } });
  return messages;
}

it('reads across chunk boundaries without TextDecoderStream and reports each stage', async () => {
  vi.stubGlobal('TextDecoderStream', undefined);
  const log = readFileSync('test/fixtures/webui-v11-single-leg-404.log', 'utf8');
  const padding = 'x\n'.repeat(262143) + 'xé\n';
  const messages = await parse(new Blob([padding, log]));
  expect(messages.filter(m => m.type === 'progress')).toHaveLength(2);
  expect(messages.filter(m => m.type === 'stage').map(m => m.label)).toEqual([
    'Reading log', 'Parsing SIP messages', 'Grouping messages into calls', 'Loading call results',
  ]);
  expect(messages.at(-1)).toMatchObject({ type: 'complete', result: { calls: [{ cid: 118 }] } });
});

it('fails explicitly if a file stops yielding bytes before its reported end', async () => {
  const file = new Blob(['log']);
  vi.spyOn(file, 'slice').mockReturnValue(new Blob());
  const messages = await parse(file);
  expect(messages.at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('local copy') });
});

it.each(['utf8', 'utf16le', 'utf16be'])('imports Windows line endings in %s', async encoding => {
  const log = readFileSync('test/fixtures/webui-v11-single-leg-404.log', 'utf8')
    .replace(/\r?\n/g, '\r\n');
  const data = Buffer.from('\uFEFF' + log, encoding === 'utf8' ? 'utf8' : 'utf16le');
  if (encoding === 'utf16be') data.swap16();
  const messages = await parse(new Blob([new Uint8Array(data)]));
  expect(messages.at(-1)).toMatchObject({
    type: 'complete', result: { calls: [{ cid: 118, finalResponseCode: 404 }] },
  });
});

const original = readFileSync('test/fixtures/webui-v11-single-leg-404.log', 'utf8');
const noCid = original.replace(/\[CID:\d+\]|GCID=\d+/g, '');

it.each(['Call-ID', 'i'])('recovers the ladder using %s without a Ribbon CID', async header => {
  const messages = await parse(new Blob([noCid.replaceAll('Call-ID:', header + ':')]));
  const last = messages.at(-1);
  expect(last?.type).toBe('complete');
  if (last?.type !== 'complete') return;
  const { calls, unmatchedMessages } = last.result;
  expect(unmatchedMessages).toHaveLength(0);
  expect(calls).toHaveLength(1);
  expect(calls[0].cid).toBeLessThan(0);
  expect(calls[0].legs[0].messages).toHaveLength(3);
  expect(calls[0].finalResponseCode).toBe(404);
  expect(calls[0].allMessages.every(m => !m.cid)).toBe(true);
});

it('keeps distinct SIP IDs separate even with identical numbers and timestamps', async () => {
  const other = noCid.replace(/Call-ID: .+/g, 'Call-ID: other@example.org');
  const last = (await parse(new Blob([noCid, '\n', other]))).at(-1);
  expect(last?.type).toBe('complete');
  if (last?.type !== 'complete') return;
  expect(last.result.calls.map(c => c.cid)).toEqual([-1, -2]);
});

it('leaves messages without either identifier available for inspection', async () => {
  const last = (await parse(new Blob([noCid.replaceAll('Call-ID:', 'X-Missing:')]))).at(-1);
  expect(last?.type).toBe('complete');
  if (last?.type !== 'complete') return;
  expect(last.result.calls).toHaveLength(0);
  expect(last.result.unmatchedMessages).toHaveLength(3);
});

it('prefers a real CID anywhere in the same SIP group', async () => {
  const last = (await parse(new Blob([noCid, '\n', original]))).at(-1);
  expect(last).toMatchObject({ type: 'complete', result: { calls: [{ cid: 118 }] } });
});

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

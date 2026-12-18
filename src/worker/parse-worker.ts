/**
 * Web Worker that parses Ribbon SBC log files off the main thread.
 *
 * Uses bounded slices and a streaming text decoder to avoid loading
 * the entire file into memory at once.
 */

import { SipExtractor, checkLineLength } from '../parser/sip-extractor.js';
import { detectVersion, isLogLine } from '../parser/log-line.js';
import { correlateMessages } from '../analysis/correlator.js';
import type { WorkerRequest, WorkerResponse } from './worker-protocol.js';
import type { LogVersion, ParseResult } from '../model/types.js';

const DEFAULT_MAX_SIZE_MB = 200;
const CHUNK_SIZE = 512 * 1024;

let cancelled = false;

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;

  if (msg.type === 'cancel') {
    cancelled = true;
    return;
  }

  if (msg.type === 'parse') {
    cancelled = false;
    await parseFile(msg.file, msg.maxSizeMb ?? DEFAULT_MAX_SIZE_MB);
  }
};

function post(msg: WorkerResponse): void {
  self.postMessage(msg);
}

async function parseFile(file: File, maxSizeMb: number): Promise<void> {
  const startTime = performance.now();

  // Size check
  if (file.size > maxSizeMb * 1024 * 1024) {
    post({ type: 'error', message: `File too large (${(file.size / 1024 / 1024).toFixed(1)}MB). Maximum is ${maxSizeMb}MB.` });
    return;
  }

  try {
    const extractor = new SipExtractor();
    let detectedVersion: LogVersion | null = null;
    let lineNumber = 0;
    let bytesProcessed = 0;
    let partialLine = '';

    post({ type: 'stage', label: 'Reading log' });
    let decoder: TextDecoder | undefined;
    while (bytesProcessed < file.size) {
      if (cancelled) {
        post({ type: 'cancelled' });
        return;
      }

      const chunk = await file.slice(bytesProcessed, bytesProcessed + CHUNK_SIZE).arrayBuffer();
      if (!chunk.byteLength) throw new Error('Unable to read the file. Try a local copy.');
      if (!decoder) {
        const [a, b] = new Uint8Array(chunk);
        const encoding = a === 0xff && b === 0xfe ? 'utf-16le'
          : a === 0xfe && b === 0xff ? 'utf-16be' : 'utf-8';
        decoder = new TextDecoder(encoding);
      }
      bytesProcessed += chunk.byteLength;
      const value = decoder.decode(chunk, { stream: bytesProcessed < file.size });

      // Split into lines, handling partial lines across chunks
      const text = partialLine + value;
      // Split after joining chunks so a CR and LF in separate reads stay paired.
      const lines = text.split(/\r?\n/);
      partialLine = lines.pop() ?? '';
      checkLineLength(partialLine.length);

      for (const line of lines) {
        lineNumber++;
        extractor.processLine(line, lineNumber);

        // Auto-detect version from first parseable line
        if (detectedVersion === null && isLogLine(line)) {
          detectedVersion = detectVersion(line);
        }
      }

      post({ type: 'progress', bytesProcessed, totalBytes: file.size, linesProcessed: lineNumber });
    }

    // Process any remaining partial line
    if (partialLine) {
      lineNumber++;
      extractor.processLine(partialLine, lineNumber);
    }

    extractor.finish(lineNumber);

    if (cancelled) {
      post({ type: 'cancelled' });
      return;
    }

    // Build SIP messages and correlate into calls
    post({ type: 'stage', label: 'Parsing SIP messages' });
    const sipMessages = extractor.buildSipMessages();
    post({ type: 'stage', label: 'Grouping messages into calls' });
    const { calls, unmatchedMessages, warnings } = correlateMessages(sipMessages);

    for (const call of calls) {
      const rows = call.legs.reduce((count, leg) => count + leg.messages.length, 0);
      if (rows > 2000) {
        throw new Error('A call exceeds 2000 diagram rows. Import a smaller time range.');
      }
    }

    const parseDurationMs = performance.now() - startTime;

    const result: ParseResult = {
      version: detectedVersion ?? 'v13',
      calls,
      unmatchedMessages,
      warnings,
      totalLines: lineNumber,
      totalBytes: file.size,
      parseDurationMs,
    };

    post({ type: 'stage', label: 'Loading call results' });
    post({ type: 'complete', result });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
}

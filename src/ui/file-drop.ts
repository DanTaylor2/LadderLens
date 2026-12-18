/**
 * File drop zone and progress UI.
 *
 * Renders a drag-and-drop target area with file picker fallback,
 * progress bar during parsing, and cancel support.
 */

import type { WorkerRequest, WorkerResponse } from '../worker/worker-protocol.js';
import type { ParseResult } from '../model/types.js';

export interface FileDropOptions {
  container: HTMLElement;
  onComplete: (result: ParseResult) => void;
  onError: (message: string) => void;
}

export class FileDrop {
  private container: HTMLElement;
  private onComplete: (result: ParseResult) => void;
  private onError: (message: string) => void;
  private timeout?: number;
  private startupTimeout?: number;
  private worker: Worker | null = null;
  private dropZone!: HTMLElement;
  private progressBar!: HTMLElement;
  private progressFill!: HTMLElement;
  private progressText!: HTMLElement;
  private cancelBtn!: HTMLElement;
  private statusText!: HTMLElement;

  constructor(opts: FileDropOptions) {
    this.container = opts.container;
    this.onComplete = opts.onComplete;
    this.onError = opts.onError;
    this.render();
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="file-drop-zone" id="dropZone">
        <div class="file-drop-content">
          <svg class="file-drop-icon" viewBox="0 0 48 48" width="48" height="48">
            <path d="M24 4L12 16h8v12h8V16h8L24 4z" fill="currentColor" opacity="0.6"/>
            <path d="M8 36v4c0 2.2 1.8 4 4 4h24c2.2 0 4-1.8 4-4v-4H8z" fill="currentColor" opacity="0.4"/>
          </svg>
          <p class="file-drop-label">Drop a Ribbon SBC WebUI export here</p>
          <p class="file-drop-sublabel">or <button class="file-pick-btn" id="filePick">choose file</button></p>
          <p class="file-drop-hint">.log files up to 200MB</p>
        </div>
        <input type="file" id="fileInput" accept=".log,.txt" style="display:none">
      </div>
      <div class="file-progress" id="progressArea" style="display:none">
        <div class="progress-bar" id="progressBar">
          <div class="progress-fill" id="progressFill"></div>
        </div>
        <div class="progress-info">
          <span id="progressText" role="status">Parsing...</span>
          <button class="cancel-btn" id="cancelBtn">Cancel</button>
        </div>
      </div>
      <div class="file-status" id="statusText" role="alert"></div>
    `;

    this.dropZone = this.container.querySelector('#dropZone')!;
    this.progressBar = this.container.querySelector('#progressBar')!;
    this.progressFill = this.container.querySelector('#progressFill')!;
    this.progressText = this.container.querySelector('#progressText')!;
    this.cancelBtn = this.container.querySelector('#cancelBtn')!;
    this.statusText = this.container.querySelector('#statusText')!;

    const fileInput = this.container.querySelector('#fileInput') as HTMLInputElement;
    const filePick = this.container.querySelector('#filePick')!;
    const progressArea = this.container.querySelector('#progressArea') as HTMLElement;

    // Drag and drop
    const surface = this.container.closest<HTMLElement>('#landingPage') ?? this.dropZone;
    surface.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      this.dropZone.classList.add('drag-over');
    });
    surface.addEventListener('dragleave', () => {
      this.dropZone.classList.remove('drag-over');
    });
    surface.addEventListener('drop', (e) => {
      e.preventDefault();
      this.dropZone.classList.remove('drag-over');
      const file = (e as DragEvent).dataTransfer?.files[0];
      if (file && !this.worker) this.startParse(file);
    });

    // File picker
    filePick.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) this.startParse(file);
      fileInput.value = '';
    });

    // Cancel
    this.cancelBtn.addEventListener('click', () => {
      if (this.worker) {
        this.cleanup();
        this.reset();
      }
    });
  }

  private startParse(file: File): void {
    this.cleanup();
    this.statusText.textContent = '';
    this.dropZone.style.display = 'none';
    const progressArea = this.container.querySelector('#progressArea') as HTMLElement;
    progressArea.style.display = 'block';
    this.progressFill.style.width = '0%';
    this.progressText.textContent = 'Starting local parser…';
    try {
      this.launch(file);
    } catch {
      this.fail('Could not start the local parser. Reload the page and try a local copy of the file.');
    }
  }

  private fail(message: string): void {
    this.cleanup();
    this.showError(message);
    this.onError(message);
  }

  private launch(file: File): void {
    const worker = new Worker(
      new URL('../worker/parse-worker.ts', import.meta.url),
      { type: 'module' }
    );
    this.worker = worker;
    this.startupTimeout = window.setTimeout(() => {
      this.fail('The parser did not start. Reload the page and check whether the browser blocks workers.');
    }, 20_000);

    // A worker busy with synchronous parsing cannot service a cancel message.
    this.timeout = window.setTimeout(() => {
      this.fail('Import timed out during ' + this.progressText.textContent + '. Try a smaller time range.');
    }, 120_000);

    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      if (this.worker !== worker) return;
      window.clearTimeout(this.startupTimeout);
      const msg = event.data;

      switch (msg.type) {
        case 'stage':
          this.progressText.textContent = msg.label + '…';
          break;
        case 'progress': {
          const pct = (msg.bytesProcessed / msg.totalBytes * 100).toFixed(1);
          this.progressFill.style.width = `${pct}%`;
          const mbDone = (msg.bytesProcessed / 1024 / 1024).toFixed(1);
          const mbTotal = (msg.totalBytes / 1024 / 1024).toFixed(1);
          this.progressText.textContent = `${mbDone}MB / ${mbTotal}MB — ${msg.linesProcessed.toLocaleString()} lines`;
          break;
        }
        case 'complete':
          this.cleanup();
          if (!msg.result.calls.some(call => !call.isOptions)) {
            const { totalLines, calls, unmatchedMessages } = msg.result;
            if (unmatchedMessages.length) {
              this.showUnmatched(msg.result);
              return;
            }
            const reason = calls.length ? 'Only SIP OPTIONS sessions were found.' : 'No SIP calls were recognised.';
            this.showError(`${reason} Read ${totalLines.toLocaleString()} line${totalLines === 1 ? '' : 's'}. Choose an uncompressed Ribbon SBC WebUI log containing a call.`);
            return;
          }
          this.showDone(file.name, msg.result);
          this.onComplete(msg.result);
          break;
        case 'error':
          this.fail(msg.message);
          break;
        case 'cancelled':
          this.cleanup();
          this.reset();
          break;
      }
    };

    worker.onerror = (err) => {
      if (this.worker === worker) this.fail(err.message || 'Parser unavailable. Reload the page and retry.');
    };
    worker.onmessageerror = () => {
      if (this.worker === worker) this.fail('Could not load the parser results. Try a smaller time range.');
    };

    const msg: WorkerRequest = { type: 'parse', file };
    worker.postMessage(msg);
  }

  private cleanup(): void {
    window.clearTimeout(this.startupTimeout);
    window.clearTimeout(this.timeout);
    this.timeout = undefined;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  private showDone(fileName: string, result: ParseResult): void {
    const progressArea = this.container.querySelector('#progressArea') as HTMLElement;
    progressArea.style.display = 'none';
    const status = document.createElement('span');
    status.className = 'status-success';
    const name = document.createElement('strong');
    name.textContent = fileName;
    status.append('Parsed ', name, `: ${result.calls.length} calls, ${result.totalLines.toLocaleString()} lines in ${(result.parseDurationMs / 1000).toFixed(1)}s`);
    this.statusText.replaceChildren(status);
  }

  private showError(message: string): void {
    const progressArea = this.container.querySelector('#progressArea') as HTMLElement;
    progressArea.style.display = 'none';
    this.dropZone.style.display = '';
    const status = document.createElement('span');
    status.className = 'status-error';
    status.textContent = message;
    this.statusText.replaceChildren(status);
  }

  private showUnmatched({ unmatchedMessages, totalLines }: ParseResult): void {
    this.showError(`Read ${totalLines.toLocaleString()} lines. No calls could be linked. Check for an INVITE with a Call-ID or Ribbon CID. You can inspect the ungrouped SIP messages below.`);
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = `Inspect ${unmatchedMessages.length.toLocaleString()} ungrouped messages · private data`;
    const previous = document.createElement('button');
    const next = document.createElement('button');
    const position = document.createElement('span');
    const raw = document.createElement('pre');
    previous.className = next.className = 'btn btn-sm';
    previous.textContent = 'Previous';
    next.textContent = 'Next';
    let index = 0;
    function show(i: number) {
      index = i;
      const msg = unmatchedMessages[i];
      previous.disabled = i === 0;
      next.disabled = i === unmatchedMessages.length - 1;
      position.textContent = ` ${i + 1} of ${unmatchedMessages.length} · line ${msg.startLine} `;
      raw.textContent = msg.rawText;
      raw.scrollTop = 0;
    }
    previous.onclick = () => show(index - 1);
    next.onclick = () => show(index + 1);
    details.ontoggle = () => {
      if (details.open) show(index);
      else raw.textContent = '';
    };
    details.append(summary, previous, position, next, raw);
    this.statusText.append(details);
  }

  private reset(): void {
    const progressArea = this.container.querySelector('#progressArea') as HTMLElement;
    progressArea.style.display = 'none';
    this.dropZone.style.display = '';
    this.statusText.textContent = '';
  }

  /** Show the drop zone again (e.g. for loading a new file) */
  showDropZone(): void {
    this.reset();
  }
}

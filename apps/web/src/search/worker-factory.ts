// A same-origin module file built by Vite, never a Blob or data URL, so the server's CSP is
// unchanged (SPEC-023 AC-36).
import type { FromWorker, ToWorker } from './types.js';

export interface SearchWorker {
  post(message: ToWorker): void;
  listen(listener: (message: FromWorker) => void): void;
  terminate(): void;
}

export function createSearchWorker(): SearchWorker | null {
  if (typeof Worker === 'undefined') return null;
  const worker = new Worker(new URL('./search.worker.ts', import.meta.url), { type: 'module' });
  return {
    post: (message) => {
      worker.postMessage(message);
    },
    listen: (listener) => {
      worker.onmessage = (event: MessageEvent<FromWorker>) => {
        listener(event.data);
      };
    },
    terminate: () => {
      worker.terminate();
    },
  };
}

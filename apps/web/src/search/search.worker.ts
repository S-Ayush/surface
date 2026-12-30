// The search worker (SPEC-023 §4.1): the index lives here, in memory only, off the main thread.
import { createSearchHandler } from './handler.js';
import type { ToWorker } from './types.js';

const handle = createSearchHandler((message) => {
  self.postMessage(message);
});
self.onmessage = (event: MessageEvent<ToWorker>) => {
  handle(event.data);
};

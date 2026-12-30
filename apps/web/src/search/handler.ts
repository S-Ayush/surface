// The worker's message loop over the index, apart from the worker so tests run it in-process.
import { SearchIndex } from './index-core.js';
import type { FromWorker, ToWorker } from './types.js';

export function createSearchHandler(
  post: (message: FromWorker) => void,
): (message: ToWorker) => void {
  const index = new SearchIndex();
  return (message) => {
    switch (message.type) {
      case 'apply':
        for (const { kind, id } of message.removes) index.remove(kind, id);
        for (const doc of message.upserts) index.upsert(doc);
        return;
      case 'built':
        return;
      case 'query':
        post({
          type: 'result',
          id: message.id,
          result: index.search(message.text, message.options),
        });
    }
  };
}

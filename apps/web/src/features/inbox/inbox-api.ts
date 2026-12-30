// The rows' records the device doesn't hold, from `notification.list {notifications}` (SPEC-040 §7).
// A read, so it doesn't go through the mutation queue. Tests provide a fake through the context.
import { notificationList } from '@surface/operations';
import { createContext, useContext } from 'react';
import type { z } from 'zod';
import { csrfFetch } from '../../app/http.js';
import { postOperation, type OperationAnswer } from '../files/operation.js';

export type ListedNotification = z.output<(typeof notificationList)['output']>['nodes'][number];

export interface InboxApi {
  /** At most 100 ids. */
  list(
    ids: readonly string[],
  ): Promise<OperationAnswer<{ readonly nodes: readonly ListedNotification[] }>>;
}

export const InboxApiContext = createContext<InboxApi | null>(null);

// Built on first use, so rendering in tests never touches `window`.
let cached: InboxApi | undefined;
const browserApi = (): InboxApi => {
  const send = csrfFetch(
    (url, init) => window.fetch(url, init),
    () => document.cookie,
  );
  return (cached ??= {
    list: (ids) =>
      postOperation(send, notificationList, { notifications: [...ids], limit: ids.length }),
  });
};
const lazy: InboxApi = { list: (ids) => browserApi().list(ids) };

export function useInboxApi(): InboxApi {
  return useContext(InboxApiContext) ?? lazy;
}

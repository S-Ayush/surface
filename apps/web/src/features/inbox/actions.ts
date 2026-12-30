// The Inbox's changes (SPEC-040 §6), each an operation through the mutation queue: they show at
// once and are sent when there is a connection.
import {
  notificationDelete,
  notificationDeleteRead,
  notificationMarkAllRead,
  notificationMarkRead,
  notificationSnooze,
  NOTIFICATION_BATCH_LIMIT,
} from '@surface/operations';
import { useMemo } from 'react';
import { useApp } from '../../app/context.js';
import { submitMutation, toastIfFailed } from '../teams/submit.js';

export function useInboxActions() {
  const app = useApp();
  return useMemo(
    () => ({
      markRead: (ids: readonly string[], read: boolean) => {
        const store = app.store;
        if (store === null || ids.length === 0) return;
        void submitMutation(store, notificationMarkRead, {
          notifications: ids.slice(0, NOTIFICATION_BATCH_LIMIT),
          read,
        }).then(toastIfFailed);
      },
      snooze: (notification: string, until: Date | null) => {
        const store = app.store;
        if (store === null) return;
        void submitMutation(store, notificationSnooze, {
          notification,
          until: until?.toISOString() ?? null,
        }).then(toastIfFailed);
      },
      remove: (id: string) => {
        const store = app.store;
        if (store === null) return;
        void submitMutation(store, notificationDelete, { notifications: [id] }).then(toastIfFailed);
      },
      readAll: () => {
        const store = app.store;
        if (store === null) return;
        void submitMutation(store, notificationMarkAllRead, {}).then(toastIfFailed);
      },
      deleteRead: () => {
        const store = app.store;
        if (store === null) return;
        void submitMutation(store, notificationDeleteRead, {}).then(toastIfFailed);
      },
    }),
    [app],
  );
}

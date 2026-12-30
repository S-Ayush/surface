// Having an issue's full page open for 1 s marks its Inbox row read (SPEC-040 §7).
import { notificationState } from '@surface/domain';
import { Notification } from '@surface/domain/model';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { useInboxActions } from './actions.js';

export const READ_AFTER_MS = 1000;

// Server rendering has no document.
const isVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';

/** Whether the window can be seen: nothing is read in a hidden one. */
export function useVisible(): boolean {
  const [visible, setVisible] = useState(isVisible);
  useEffect(() => {
    const changed = () => setVisible(isVisible());
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange', changed);
  }, []);
  return visible;
}

/** `issueId` null: nothing to do (the embedded page, whose Inbox marks its own rows). */
export function useReadOnOpen(issueId: string | null): void {
  const app = useApp();
  const { markRead } = useInboxActions();
  // The unread row, with its newest event: a later event on the open page is read again.
  const unread = useObserved(
    useCallback(() => {
      const store = app.readyStore;
      const userId = app.session?.userId;
      if (store === null || issueId === null) return '';
      const row = store.pool
        .all(Notification)
        .find((n) => n.userId === userId && n.issueId === issueId);
      return row !== undefined && notificationState(row, new Date()) === 'unread'
        ? `${row.id} ${row.lastEventAt}`
        : '';
    }, [app, issueId]),
  );
  const visible = useVisible();
  // Once per event: marking it unread elsewhere while the page stays open is left alone.
  const read = useRef('');
  useEffect(() => {
    const id = unread.split(' ')[0];
    if (!visible || id === undefined || id === '' || read.current === unread) return;
    const timer = window.setTimeout(() => {
      read.current = unread;
      markRead([id], true);
    }, READ_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [unread, visible, markRead]);
}

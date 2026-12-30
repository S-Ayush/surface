// Whether the signed-in user follows an issue, and the change either way.
import { useCallback } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { followsIssue, setSubscribed } from './subscription.js';

/** `follows` is undefined for an issue the device doesn't hold: a press couldn't know which way. */
export function useFollows(issueId: string) {
  const app = useApp();
  const follows = useObserved(
    useCallback(() => {
      const pool = app.readyStore?.pool;
      const userId = app.session?.userId;
      return pool === undefined || userId === undefined
        ? undefined
        : followsIssue(pool, userId, issueId);
    }, [app, issueId]),
  );
  const toggle = () => {
    const store = app.store;
    if (store !== null && follows !== undefined) setSubscribed(store, [issueId], !follows);
  };
  return { follows, toggle };
}

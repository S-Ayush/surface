// The "Activity" heading of the issue page with its bell button (SPEC-040 §7).
import { Button } from '@surface/ui';
import { Bell, BellOff } from 'lucide-react';
import { useCallback } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import styles from './ActivityHeader.module.css';
import { followsIssue, setSubscribed } from './subscription.js';

export function ActivityHeader({ issueId }: { issueId: string }) {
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
  return (
    <div className={styles.header}>
      <h2 className={styles.title}>Activity</h2>
      {/* Not offered for an issue the device doesn't hold: it can't tell which way a press goes. */}
      {follows !== undefined && (
        <Button
          variant="ghost"
          size="sm"
          icon={follows ? <BellOff /> : <Bell />}
          onClick={() => {
            const store = app.store;
            if (store !== null) setSubscribed(store, [issueId], !follows);
          }}
        >
          {follows ? 'Unsubscribe' : 'Subscribe'}
        </Button>
      )}
    </div>
  );
}

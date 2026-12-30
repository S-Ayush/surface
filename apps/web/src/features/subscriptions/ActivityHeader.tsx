// The "Activity" heading of the issue page with its bell button (SPEC-040 §7).
import { Button } from '@surface/ui';
import { Bell, BellOff } from 'lucide-react';
import styles from './ActivityHeader.module.css';
import { useFollows } from './use-follows.js';

export function ActivityHeader({ issueId }: { issueId: string }) {
  const { follows, toggle } = useFollows(issueId);
  return (
    <div className={styles.header}>
      <h2 className={styles.title}>Activity</h2>
      {/* Not offered for an issue the device doesn't hold: it can't tell which way a press goes. */}
      {follows !== undefined && (
        <Button variant="ghost" size="sm" icon={follows ? <BellOff /> : <Bell />} onClick={toggle}>
          {follows ? 'Unsubscribe' : 'Subscribe'}
        </Button>
      )}
    </div>
  );
}

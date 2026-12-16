// The tab strip of a team's Issues page (SPEC-021 §3.1; PLAN-021 S16): three links, each its own
// address. Custom view tabs join it in S18.
import type { BuiltInTab } from '@surface/domain';
import { Link } from '@tanstack/react-router';
import { teamTabPath } from './team-tab-paths.js';
import styles from '../issues/IssueList.module.css';

const TABS: readonly { readonly tab: BuiltInTab; readonly label: string }[] = [
  { tab: 'all', label: 'All issues' },
  { tab: 'active', label: 'Active' },
  { tab: 'backlog', label: 'Backlog' },
];

export function TeamTabs({ teamKey, tab }: { teamKey: string; tab: BuiltInTab }) {
  return (
    <nav aria-label="Issue views" className={styles.tabs}>
      {TABS.map(({ tab: value, label }) => (
        <Link
          key={value}
          to={teamTabPath(teamKey, value)}
          activeOptions={{ exact: true }}
          className={styles.tab}
          aria-current={value === tab ? 'page' : undefined}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

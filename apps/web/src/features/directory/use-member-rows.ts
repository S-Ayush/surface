// The rows of a profile tab: the replica's alone on one's own profile, merged with the server's on
// another member's (SPEC-023 §3.7 item 4). Asks again on window focus.
import { useReplicaReloads } from '../../app/replica-reload.js';
import { Issue } from '@surface/domain/model';
import { useCallback, useEffect, useState } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { useIssueApi } from '../issues/issue-api.js';
import { buildGroups, type ListGroup, type ListScope } from '../issues/list-model.js';
import { readListLookups } from '../issues/useIssueRows.js';
import { mergeMemberIssues, readMemberIssues, type MemberIssues } from './member-issues.js';
import type { ProfileTab } from './profile-path.js';

export type MemberRows =
  | { readonly ready: false }
  | {
      readonly ready: true;
      readonly groups: readonly ListGroup[];
      /** What to tell the user about what the list leaves out, if anything. */
      readonly note: string | null;
    };

const LOADING: MemberIssues = { status: 'loading' };

export function useMemberRows(userId: string, tab: ProfileTab, own: boolean): MemberRows {
  const app = useApp();
  const api = useIssueApi();
  // An answer from before the replica was reloaded is dropped: access may have changed since.
  const reloads = useReplicaReloads();
  const [answer, setAnswer] = useState<{ reloads: number; issues: MemberIssues }>();
  const read = answer?.reloads === reloads ? answer.issues : LOADING;
  useEffect(() => {
    if (own) return;
    let current = 0;
    let live = true;
    const load = () => {
      const mine = ++current;
      void readMemberIssues(api, userId, tab).then((issues) => {
        if (live && mine === current) setAnswer({ reloads, issues });
      });
    };
    load();
    window.addEventListener('focus', load);
    return () => {
      live = false;
      window.removeEventListener('focus', load);
    };
  }, [api, userId, tab, own, reloads]);
  return useObserved(
    useCallback((): MemberRows => {
      const store = app.readyStore;
      if (store === null) return { ready: false };
      const { pool } = store;
      const held = pool.all(Issue);
      const issues = read.status === 'ready' ? mergeMemberIssues(held, read.issues) : held;
      const scope: ListScope = { kind: tab, userId };
      const note = own
        ? null
        : read.status === 'unavailable'
          ? "You're offline. Showing only issues on this device."
          : read.status === 'ready' && read.capped
            ? 'Showing the 500 most recently updated issues.'
            : null;
      return {
        ready: true,
        // Profile lists leave Triage issues out, the Created tab too (SPEC-042 §4.6).
        groups: buildGroups(scope, 'active', issues, readListLookups(pool), false),
        note,
      };
    }, [app, read, userId, tab, own]),
  );
}

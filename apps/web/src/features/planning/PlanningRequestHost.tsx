// Opens the issue page for a planning request (`planning-request.ts`), so `Mod+Shift+O` and
// "Move to team…" work from a list row as well as from the page. Mounted once in `SHELL_HOSTS`.
import { Issue, Team } from '@surface/domain/model';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useSyncExternalStore } from 'react';
import { useApp } from '../../app/context.js';
import { canonicalIssuePath } from '../issues/issue-url.js';
import { planningRequests } from './planning-request.js';

export function PlanningRequestHost() {
  const app = useApp();
  const navigate = useNavigate();
  const request = useSyncExternalStore(
    planningRequests.subscribe,
    planningRequests.snapshot,
    planningRequests.snapshot,
  );
  useEffect(() => {
    if (request === undefined) return;
    const pool = app.readyStore?.pool;
    const issue = pool?.get(Issue, request.issueId);
    const team = issue === undefined ? undefined : pool?.get(Team, issue.teamId);
    if (issue === undefined || team === undefined) return;
    const path = canonicalIssuePath(issue, team.key);
    // Already there: the page's own component takes the request, no navigation needed.
    if (window.location.pathname.startsWith(path.split('/').slice(0, 3).join('/'))) return;
    void navigate({ href: path });
  }, [request, app, navigate]);
  return null;
}

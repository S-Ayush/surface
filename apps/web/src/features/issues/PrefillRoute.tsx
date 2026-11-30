// `/new?…` and `/team/:key/new?…` (SPEC-023 §3.9, PLAN-023 S26). Opening one shows the page under
// it (the home view, or the team's list) and leaves the link for `IssuesHost`, which opens the
// composer over that page as a modal. The address is replaced with the page's own (E22), so a
// reload or Back doesn't open the composer again. Nothing is created here: the link only opens UI,
// so it is no write and needs no CSRF token (architecture rule 1).
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useCallback, useEffect, useRef } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { teamIssuesPath } from './IssueNavHost.js';
import { prefillRequest } from './prefill.js';

export function PrefillRoute({ teamKey }: { readonly teamKey: string | undefined }) {
  const app = useApp();
  const navigate = useNavigate();
  // The query as typed (history's), not the router's rewrite of it: repeated keys, `1.0` and big
  // numbers must reach the parser unchanged (SPEC-023 §3.9).
  const router = useRouter();
  // The team's list is the page underneath only once the replica says the team is visible; a key
  // the user can't see reads like an unknown one and falls back to home (E20).
  const ready = useObserved(
    useCallback(() => app.readyStore !== null && app.session !== null, [app]),
  );
  const underlying = useObserved(
    useCallback(() => {
      if (teamKey === undefined) return '/';
      const team = app.team(teamKey);
      return team === undefined ? '/' : teamIssuesPath(team.key);
    }, [app, teamKey]),
  );
  const left = useRef(false);
  useEffect(() => {
    if (!ready || left.current) return;
    left.current = true;
    prefillRequest.set({ search: router.history.location.search, teamKey });
    void navigate({ href: underlying, replace: true });
  }, [ready, router, teamKey, underlying, navigate]);
  return null;
}

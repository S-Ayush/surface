// The filter menu's and chips' lookups, read from the replica and nowhere else (SPEC-021 §3.2,
// §5.3). The replica holds only what the user may see, so a private team they aren't in has no
// row: no choice, no count and no name can come from it, and when a team turns private or the user
// leaves one, its rows leave the replica and everything built from this read follows at once.
import { Label, Team, User, WorkflowStatus } from '@surface/domain/model';
import type { ReadonlyPool } from '@surface/sync-client';
import { useCallback } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import type { FilterLookups } from './filter-values.js';

const EMPTY: FilterLookups = { me: null, teams: [], statuses: [], labels: [], users: [] };

export function readFilterLookups(pool: ReadonlyPool, me: string | null): FilterLookups {
  return {
    me,
    teams: pool.all(Team).map((t) => ({
      id: t.id,
      key: t.key,
      name: t.name,
      estimate: {
        scale: t.estimateScale,
        extended: t.estimateExtended,
        allowZero: t.estimateAllowZero,
      },
    })),
    statuses: pool.all(WorkflowStatus).map((s) => ({
      id: s.id,
      teamId: s.teamId,
      name: s.name,
      category: s.category,
      position: s.position,
      color: s.color,
    })),
    labels: pool.all(Label).map((l) => ({
      id: l.id,
      teamId: l.teamId,
      name: l.name,
      color: l.color,
      parentId: l.parentId,
      isGroup: l.isGroup,
      archived: l.archivedAt !== null,
    })),
    users: pool.all(User).map((u) => ({ id: u.id, name: u.name, active: u.active })),
  };
}

/** The lookups, re-read when a team, status, label or user row changes (a delta, a rename). */
export function useFilterLookups(): FilterLookups {
  const app = useApp();
  const read = useCallback((): FilterLookups => {
    const store = app.readyStore;
    if (store === null) return EMPTY;
    return readFilterLookups(store.pool, app.session?.userId ?? null);
  }, [app]);
  return useObserved(read);
}

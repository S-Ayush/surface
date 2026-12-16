// Issue list groups for a cycle or a project, built from the replica with the list's own rules.
import { Issue } from '@surface/domain/model';
import { useCallback } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { buildGroups, type ListGroup } from '../issues/list-model.js';
import { readListLookups } from '../issues/useIssueRows.js';

export function usePlanningRows(field: 'cycleId' | 'projectId', id: string): readonly ListGroup[] {
  const app = useApp();
  return useObserved(
    useCallback(() => {
      const store = app.readyStore;
      if (store === null) return [];
      const { pool } = store;
      const lookups = readListLookups(pool);
      const issues = pool.all(Issue).filter((issue) => issue[field] === id);
      // `buildGroups` selects by scope; the rows are already chosen here, so each team's are
      // grouped as that team's list would show them.
      const teams = [...new Set(issues.map((issue) => issue.teamId))].sort();
      return teams.flatMap((teamId) =>
        buildGroups({ kind: 'team', teamId }, 'active', issues, lookups).map((group) =>
          teams.length === 1 ? group : { ...group, key: `${teamId}:${group.key}` },
        ),
      );
    }, [app, field, id]),
  );
}

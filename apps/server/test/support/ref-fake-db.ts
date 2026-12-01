/**
 * An in-memory stand-in for the reference queries of `refs/sources.ts` and `refs/elements.ts`
 * (PLAN-022 S4): it models each query's visibility and key-team filters and name matching, counts
 * every query, and can leak on purpose. A fake cannot prove the SQL is right; the Postgres leak
 * tests (`ref-elements.leak.int.test.ts`) make the same comparison on a real database.
 */
import type { Queryable } from '../../src/db/pool.js';

export interface FakeIssue {
  id: string;
  teamId: string;
  teamKey: string;
  number: number;
  syncGroups: string[];
}
export interface FakeUser {
  id: string;
  email: string;
  name: string;
  displayName: string;
  role: string;
  active: boolean;
  syncGroups: string[];
}
export interface FakeStatus {
  id: string;
  teamId: string;
  name: string;
  category: string;
  syncGroups: string[];
}
export interface FakeLabel {
  id: string;
  teamId: string | null;
  parentId: string | null;
  groupName: string | null;
  name: string;
  isGroup: boolean;
  syncGroups: string[];
}

export interface FakeData {
  issues: FakeIssue[];
  users: FakeUser[];
  statuses: FakeStatus[];
  labels: FakeLabel[];
}

export interface FakeDbOptions {
  /** Ignore the issue lookups' visibility and key-team filters (a SQL bug). */
  leakyIssues?: boolean;
  /** Fail every query with this error. */
  fail?: Error;
}

const c = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sees = (groups: unknown, row: string[]): boolean =>
  groups === null || (groups as string[]).some((g) => row.includes(g));
const inKey = (keyTeams: unknown, teamId: string | null, nullOk: boolean): boolean =>
  keyTeams === null || (teamId === null ? nullOk : (keyTeams as string[]).includes(teamId));

export function fakeDb(data: FakeData, options: FakeDbOptions = {}) {
  const log: { sql: string; params: unknown[] }[] = [];
  const db = {
    query: ((text: string, params: unknown[] = []) => {
      const sql = text.replace(/\s+/g, ' ').trim();
      log.push({ sql, params });
      if (options.fail) return Promise.reject(options.fail);
      return Promise.resolve({ rows: run(sql, params), rowCount: 0 });
    }) as Queryable['query'],
  } as unknown as Queryable;

  const issueOk = (row: FakeIssue, groups: unknown, keyTeams: unknown) =>
    options.leakyIssues === true ||
    (sees(groups, row.syncGroups) && inKey(keyTeams, row.teamId, false));

  function run(sql: string, p: unknown[]): unknown[] {
    // Issues, grouped.
    if (sql.includes('i.id = ANY($1::uuid[])')) {
      return data.issues.filter((i) => (p[0] as string[]).includes(i.id) && issueOk(i, p[1], p[2]));
    }
    if (sql.includes('unnest($1::text[], $4::int[])')) {
      const keys = p[0] as string[];
      const numbers = p[3] as number[];
      return data.issues.filter(
        (i) =>
          keys.some((k, n) => k === i.teamKey && numbers[n] === i.number) && issueOk(i, p[1], p[2]),
      );
    }
    // Issues, single.
    if (sql.includes('WHERE i.id = $1')) {
      return data.issues.filter((i) => i.id === p[0] && issueOk(i, p[1], p[2]));
    }
    if (sql.includes('i.number = $4')) {
      return data.issues.filter(
        (i) => i.teamKey === p[0] && i.number === p[3] && issueOk(i, p[1], p[2]),
      );
    }
    // Users, grouped.
    if (sql.includes('u.id = ANY($1::uuid[])')) {
      return data.users.filter(
        (u) => (p[0] as string[]).includes(u.id) && sees(p[1], u.syncGroups),
      );
    }
    if (sql.includes('u.email = ANY($1::text[])')) {
      return data.users.filter(
        (u) => (p[0] as string[]).includes(u.email) && sees(p[1], u.syncGroups),
      );
    }
    if (sql.includes('WITH ORDINALITY AS v(val, pos)')) {
      return (p[0] as string[]).flatMap((val, n) =>
        data.users
          .filter(
            (u) => u.displayName.toLowerCase() === val.toLowerCase() && sees(p[1], u.syncGroups),
          )
          .sort((a, b) => c(a.displayName, b.displayName) || c(a.id, b.id))
          .map((u) => ({ pos: String(n + 1), ...u })),
      );
    }
    // Users, single.
    if (sql.includes('FROM users WHERE id = $1')) {
      return data.users.filter((u) => u.id === p[0] && sees(p[1], u.syncGroups));
    }
    if (sql.includes('FROM users WHERE email = $1')) {
      return data.users.filter((u) => u.email === p[0] && sees(p[1], u.syncGroups));
    }
    if (sql.includes('FROM users WHERE lower(display_name) = lower($1)')) {
      return data.users
        .filter(
          (u) =>
            u.displayName.toLowerCase() === String(p[0]).toLowerCase() && sees(p[1], u.syncGroups),
        )
        .sort((a, b) => c(a.displayName, b.displayName) || c(a.id, b.id));
    }
    // Statuses.
    if (sql.includes('AS v(id, team)')) {
      const ids = p[0] as string[];
      const teams = p[1] as string[];
      return data.statuses.filter(
        (s) =>
          ids.some((id, n) => id === s.id && teams[n] === s.teamId) && sees(p[2], s.syncGroups),
      );
    }
    if (sql.includes('AS v(val, team, pos)')) {
      const vals = p[0] as string[];
      const teams = p[1] as string[];
      return vals.flatMap((val, n) =>
        data.statuses
          .filter(
            (s) =>
              s.name.toLowerCase() === val.toLowerCase() &&
              s.teamId === teams[n] &&
              sees(p[2], s.syncGroups),
          )
          .sort((a, b) => c(a.name, b.name) || c(a.id, b.id))
          .map((s) => ({ pos: String(n + 1), ...s })),
      );
    }
    if (sql.includes('FROM workflow_statuses WHERE id = $1 AND team_id = $2')) {
      return data.statuses.filter(
        (s) => s.id === p[0] && s.teamId === p[1] && sees(p[2], s.syncGroups),
      );
    }
    if (sql.includes('lower(name) = lower($1) AND team_id = $2')) {
      return data.statuses
        .filter(
          (s) =>
            s.name.toLowerCase() === String(p[0]).toLowerCase() &&
            s.teamId === p[1] &&
            sees(p[2], s.syncGroups),
        )
        .sort((a, b) => c(a.name, b.name) || c(a.id, b.id));
    }
    // Labels.
    const labelSort = (a: FakeLabel, b: FakeLabel) =>
      (a.groupName === null
        ? b.groupName === null
          ? 0
          : -1
        : b.groupName === null
          ? 1
          : c(a.groupName, b.groupName)) ||
      c(a.name, b.name) ||
      c(a.id, b.id);
    if (sql.includes('l.id = ANY($1::uuid[])')) {
      return data.labels.filter(
        (l) =>
          (p[0] as string[]).includes(l.id) &&
          sees(p[1], l.syncGroups) &&
          inKey(p[2], l.teamId, true),
      );
    }
    if (sql.includes('AS v(val, team, grp, pos)')) {
      const vals = p[0] as string[];
      const teams = p[1] as string[];
      const grps = p[2] as string[];
      return vals.flatMap((val, n) =>
        data.labels
          .filter(
            (l) =>
              l.name.toLowerCase() === val.toLowerCase() &&
              (l.teamId === null || l.teamId === teams[n]) &&
              (grps[n] === '' || l.groupName?.toLowerCase() === grps[n]?.toLowerCase()) &&
              sees(p[3], l.syncGroups) &&
              inKey(p[4], l.teamId, true),
          )
          .sort(labelSort)
          .map((l) => ({ pos: String(n + 1), ...l })),
      );
    }
    if (sql.includes('WHERE l.id = $1')) {
      return data.labels.filter(
        (l) => l.id === p[0] && sees(p[1], l.syncGroups) && inKey(p[2], l.teamId, true),
      );
    }
    if (sql.includes('lower(l.name) = lower($1)')) {
      return data.labels
        .filter(
          (l) =>
            l.name.toLowerCase() === String(p[0]).toLowerCase() &&
            (l.teamId === null || l.teamId === p[1]) &&
            sees(p[2], l.syncGroups) &&
            (p[3] === null || l.groupName?.toLowerCase() === (p[3] as string).toLowerCase()) &&
            inKey(p[4], l.teamId, true),
        )
        .sort(labelSort);
    }
    throw new Error(`The fake database has no answer for: ${sql.slice(0, 120)}`);
  }

  return {
    db,
    log,
    /** Queries that touched the given table word (`users`, `workflow_statuses`, `labels`, `issues`). */
    queries: (table: string) => log.filter((q) => q.sql.includes(table)),
  };
}

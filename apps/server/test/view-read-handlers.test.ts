// PLAN-021 S4 (SPEC-021 §5.2, E19; permissions.md §5): the rule that decides which views an actor
// reads, as the SQL it renders (no database), for `view.get`, `view.list` and `ViewRef`.
//
// Mutation to check (nobody has run these tests or shown they fail with it): in `viewConditions`
// (handlers/views/access.ts) drop the `ne(customViews.scope, 'personal')` that follows `own` in
// the key branch. Reads would behave the same (the team condition after it already leaves personal
// views out), so only the test that checks the SQL text, "never gives a key limited to some teams
// a personal view", fails (it counts two `personal` parameters). The behaviour is covered by
// view-read-leak.int.test.ts, whose real mutations are listed at its top.
import { randomUUID } from 'node:crypto';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { systemActor } from '@surface/domain';
import { readableFilter, viewConditions, viewVisibleSql } from '../src/handlers/views/access.js';
import { VIEW_VISIBLE_SQL } from '../src/executor/refs/sources.js';
import { actorFor } from './helpers.js';

const render = (value: SQL | undefined) =>
  value === undefined ? undefined : new PgDialect({ casing: 'snake_case' }).sqlToQuery(value);

const me = randomUUID();
const team = randomUUID();
const key = (teamIds: readonly string[] | null) =>
  actorFor(
    { id: me, role: 'admin' },
    { kind: 'api', apiKey: { id: 'k', permissions: null, teamIds, allowDestructive: true } },
  );

describe('which views an actor reads (SPEC-021 §5.2)', () => {
  it('puts no condition on the system actor', () => {
    expect(viewConditions(systemActor())).toBeUndefined();
    expect(viewVisibleSql(systemActor())).toBeUndefined();
  });

  it('limits a signed-in user to workspace and team views and their own personal views', () => {
    const q = render(viewConditions(actorFor({ id: me })));
    expect(q?.sql).toContain('"scope" <> $1');
    expect(q?.sql).toContain('"owner_id" = $2');
    expect(q?.params).toEqual(['personal', me]);
  });

  it('gives an Admin no more than a member: another user’s personal view is not theirs', () => {
    expect(render(viewConditions(actorFor({ id: me, role: 'admin' })))).toEqual(
      render(viewConditions(actorFor({ id: me, role: 'member' }))),
    );
  });

  it('adds the sync groups to every non-system actor', () => {
    expect(render(viewVisibleSql(actorFor({ id: me })))?.sql).toContain('"sync_groups" &&');
  });

  it('never gives a key limited to some teams a personal view, even its owner’s', () => {
    const q = render(viewConditions(key([team])));
    // Both the owner clause and the key's own "not personal" clause are there.
    expect(q?.params.filter((p) => p === 'personal')).toHaveLength(2);
    expect(q?.params).toContain(team);
    expect(q?.params).toContain('workspace');
  });

  it('gives a key for no team workspace views only, never an empty IN list', () => {
    const q = render(viewConditions(key([])));
    expect(q?.sql).not.toMatch(/in \(\)/i);
    expect(q?.params).toContain('workspace');
    expect(q?.params).not.toContain(team);
  });

  it('treats only a key with teamIds null as a key for every team', () => {
    const all = render(viewConditions(key(null)));
    expect(all).toEqual(render(viewConditions(actorFor({ id: me }))));
    expect(render(viewConditions(key([])))).not.toEqual(all);
  });
});

describe('the reference lookup’s rule (SPEC-021 §5.2, §5.3)', () => {
  it('needs the sync group and, for a personal view, the actor’s own', () => {
    expect(VIEW_VISIBLE_SQL).toContain('v.sync_groups && $2::text[]');
    expect(VIEW_VISIBLE_SQL).toContain("v.scope <> 'personal' OR v.owner_id = $4::uuid");
  });

  it('narrows a limited key to workspace views and its teams, and uses null only for all teams', () => {
    expect(VIEW_VISIBLE_SQL).toContain('$3::uuid[] IS NULL');
    expect(VIEW_VISIBLE_SQL).toContain("v.scope = 'workspace'");
    expect(VIEW_VISIBLE_SQL).toContain("v.scope = 'team' AND v.team_id = ANY($3::uuid[])");
    expect(VIEW_VISIBLE_SQL).not.toContain('personal OR');
  });
});

describe('a stored filter that cannot be read (the user’s choice, 2026-12-01)', () => {
  it('is returned as a filter that matches no issues, never as one that matches all', () => {
    for (const damaged of [null, 'text', 7, { bogus: 1 }, { and: 'x' }, { field: 'status' }, []]) {
      expect(readableFilter(damaged), JSON.stringify(damaged)).toEqual({ or: [] });
    }
  });

  it('keeps a readable filter as it is, the empty `and` (matches all) included', () => {
    const condition = { field: 'priority', op: 'eq', value: 1 } as const;
    expect(readableFilter({ and: [condition] })).toEqual({ and: [condition] });
    expect(readableFilter({ and: [] })).toEqual({ and: [] });
    expect(readableFilter({ or: [] })).toEqual({ or: [] });
  });
});

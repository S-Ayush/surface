// PLAN-044 S2: `template.update` takes a status by id within `team`, so a client that changes an
// existing template's status has to name the team (SPEC-044 §4; SPEC-003 §4).
import { templateUpdate } from '@surface/operations';
import { describe, expect, it } from 'vitest';
import type { Queryable } from '../src/db/pool.js';
import { resolveRefs, type ResolveActor } from '../src/executor/refs/resolve.js';
import { actorFor } from './helpers.js';

const uuid = (n: number) => `0192f0c1-0000-7000-8000-${String(n).padStart(12, '0')}`;
const [template, team, status] = [uuid(1), uuid(2), uuid(3)];
const groups = [`team:${team}`];

/** Answers each reference lookup with the one row its table holds. */
const db = {
  query: (sql: string) => {
    const table = /FROM (\w+)/.exec(sql)?.[1];
    const rows = {
      templates: [{ id: template, teamId: team, name: 'Bug', syncGroups: groups }],
      teams: [{ id: team, key: 'ENG', name: 'Engineering', private: false, syncGroups: groups }],
      workflow_statuses: [
        { id: status, teamId: team, name: 'Todo', category: 'unstarted', syncGroups: groups },
      ],
    }[table ?? ''];
    return Promise.resolve({ rows: rows ?? [] });
  },
} as unknown as Queryable;

const actor: ResolveActor = actorFor({
  id: uuid(9),
  memberships: [{ teamId: team, private: false }],
});
const resolve = (input: object) => resolveRefs(templateUpdate, input, actor, db);

describe('template.update’s references', () => {
  it('needs the team to resolve a status', async () => {
    await expect(resolve({ template, status })).rejects.toThrow(/needs a team/);
    await expect(resolve({ template, team, status })).resolves.toMatchObject({
      status: { id: status },
    });
  });

  it('resolves a name within the team, and asks for the team without one', async () => {
    await expect(resolve({ template: 'Bug', team: 'ENG' })).resolves.toMatchObject({
      template: { id: template },
    });
    await expect(resolve({ template: 'Bug' })).rejects.toThrow(/needs a team/);
  });
});

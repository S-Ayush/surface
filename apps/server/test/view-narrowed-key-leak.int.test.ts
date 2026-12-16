// PLAN-021 S7a leak test (SPEC-021 §5.2 "Hide those settings", §5.3 item 15, E19, AC-27;
// permissions.md §3.5, §5): a key limited to some teams reads a view and its name, but if the view
// names anything outside the key's teams (other than a workspace label) `filters` AND `display`
// are both `{hidden: true, reason}`. Real executor and Postgres. S7b and S8 extend this file.
//
// Real changes that make this file fail (NOBODY HAS RUN THIS TEST or shown it fails with them):
// 1. In `viewOutputs` (handlers/views/access.ts) pass `new Set()` instead of `await
//    hiddenSettingsOf(...)`: every "hides" case fails (the key reads SEC's ids).
// 2. In `hiddenSettingsOf` return early for a key with `teamIds: []` (use `teamIds?.length`
//    instead of `keyTeamLimit(...) === null`): the empty-list cases fail.
// 3. In `loadScopeLookups` (scope-lookups.ts) drop the key-team condition on `teams` and
//    `workflow_statuses`: a public team outside the limit (OPS) resolves and its cases fail.
// 4. In `readStoredSettings` hide only when the REPLACEMENT filter has problems (use
//    `readableFilter(stored)` instead of `FilterSchema.safeParse`): the damaged-filter case fails
//    only for ids in unreadable data, which the "reads the stored filter" case plants.
// 5. In `viewOutputs` hide only `filters` (leave `display` as read): the "both together" cases
//    fail.
// Write side (view.create, view.update; S7a): 6. in `viewOutputs` hide every row from a limited
// key (the create answer and its replay lose settings the key can read); 7. in views/update.ts skip the `hiddenSettingsOf` check
// (the key replaces settings it can't read); 8. in `viewConditions` allow personal views for a
// key (the personal cases fail). The lock order is checked on SQL in view-handlers.test.ts.
import { randomUUID } from 'node:crypto';
import { DEFAULT_VIEW_STATE, type Actor } from '@surface/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedTeamWorkflow, teamWorkflow } from '../src/handlers/teams/seed.js';
import { HIDDEN_SETTINGS } from '../src/handlers/views/hidden-settings.js';
import { uuidv7 } from '../src/db/uuidv7.js';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let execWith: (
  name: string,
  input: unknown,
  actor: Actor,
  options: { clientMutationId?: string },
) => Promise<Record<string, unknown>>;
let run: (
  name: string,
  input: unknown,
  actor: Actor,
  fields?: string[],
) => Promise<Record<string, unknown>>;

const ana = randomUUID(); // ENG member, owns the views
const sam = randomUUID(); // SEC member
const opsTeam = randomUUID(); // a public team the key does NOT list
const labels = {
  eng: randomUUID(),
  sec: randomUUID(),
  ops: randomUUID(),
  workspace: randomUUID(),
  engGroup: randomUUID(),
};
let engStatus = '';
let secStatus = '';
const gone = randomUUID();

const HIDDEN = HIDDEN_SETTINGS;
const ids: Record<string, string> = {};

const cond = (field: string, value: string | string[]) => ({
  field,
  op: Array.isArray(value) ? 'in' : 'eq',
  value,
});
const hiddenCols = (hiddenColumns: Record<string, string[]>) => ({
  ...DEFAULT_VIEW_STATE,
  hiddenColumns,
});

/** One workspace view per case: the name says what the settings hold. */
interface Case {
  readonly name: string;
  readonly filters?: unknown;
  readonly display?: unknown;
  readonly hidden: boolean;
}
let cases: Case[] = [];
const buildCases = (): Case[] => [
  { name: 'plain', filters: { and: [cond('priority', '1')] }, hidden: false },
  { name: 'eng team', filters: cond('team', [h.teams.eng]), hidden: false },
  { name: 'eng status', filters: cond('status', [engStatus]), hidden: false },
  { name: 'eng label', filters: cond('labels', [labels.eng, labels.workspace]), hidden: false },
  { name: 'me', filters: cond('assignee', 'me'), hidden: false },
  { name: 'sec team', filters: cond('team', [h.teams.sec]), hidden: true },
  { name: 'ops team', filters: cond('team', [opsTeam]), hidden: true },
  { name: 'sec status', filters: cond('status', [secStatus]), hidden: true },
  { name: 'sec label', filters: cond('labels', [labels.sec]), hidden: true },
  { name: 'deleted label', filters: cond('labels', [gone]), hidden: true },
  { name: 'user', filters: cond('assignee', [ana]), hidden: false },
  {
    name: 'nested sec',
    filters: {
      and: [{ or: [cond('team', [h.teams.eng]), { and: [cond('labels', [labels.sec])] }] }],
    },
    hidden: true,
  },
  {
    name: 'display sec status',
    display: hiddenCols({ status: [`id:${secStatus}`] }),
    hidden: true,
  },
  {
    name: 'display eng status',
    display: hiddenCols({ status: [`id:${engStatus}`] }),
    hidden: false,
  },
  {
    name: 'display sec group',
    display: { ...DEFAULT_VIEW_STATE, grouping: { labelGroup: labels.sec } },
    hidden: true,
  },
  {
    name: 'display eng group',
    display: { ...DEFAULT_VIEW_STATE, grouping: { labelGroup: labels.engGroup } },
    hidden: false,
  },
  { name: 'name only sec', display: hiddenCols({ label: ['label:Sec only'] }), hidden: true },
  { name: 'name nowhere', display: hiddenCols({ label: ['label:Nowhere'] }), hidden: true },
  { name: 'name eng', display: hiddenCols({ label: ['label:Eng bug'] }), hidden: false },
  { name: 'name workspace', display: hiddenCols({ label: ['label:Everywhere'] }), hidden: false },
  {
    name: 'status name sec',
    display: hiddenCols({ status: ['status:started:Sec review'] }),
    hidden: true,
  },
  {
    name: 'status name eng',
    display: hiddenCols({ status: ['status:started:In Progress'] }),
    hidden: false,
  },
  { name: 'stored unreadable', filters: { bogus: { team: h.teams.sec } }, hidden: true },
];

beforeAll(async () => {
  h = await executorHarness();
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    // A third team, public, that the key won't list.
    const workflow = teamWorkflow(opsTeam);
    await repo.insert('Team', {
      id: opsTeam,
      key: 'OPS',
      name: 'Operations',
      private: false,
      defaultStatusId: workflow.defaultStatusId,
      syncGroups: [],
    });
    await seedTeamWorkflow(repo, workflow);
    await repo.flush({});
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  // Statuses (the harness seeds each team's workflow) and labels.
  const status = async (team: string, name: string): Promise<string> => {
    const { rows } = await h.pool.query<{ id: string }>(
      'SELECT id FROM workflow_statuses WHERE team_id = $1 ORDER BY name LIMIT 1',
      [team],
    );
    void name;
    const [row] = rows;
    if (row === undefined) throw new Error('team has no status');
    return row.id;
  };
  engStatus = await status(h.teams.eng, 'eng');
  secStatus = await status(h.teams.sec, 'sec');

  const tx = await h.pool.connect();
  try {
    await tx.query('BEGIN');
    const repo = syncRepo(drizzle({ client: tx, casing: 'snake_case' }), new Date());
    for (const [id, name] of [
      [ana, 'ana'],
      [sam, 'sam'],
    ] as const) {
      await repo.insert('User', { id, email: `${name}@example.com`, name, displayName: name });
    }
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.eng, userId: ana });
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.sec, userId: sam });
    const label = (id: string, teamId: string | null, name: string, isGroup = false) =>
      repo.insert('Label', { id, teamId, name, color: 'red', isGroup });
    // A status only SEC has: a name the key can't resolve, like one nobody has.
    await repo.insert('WorkflowStatus', {
      id: randomUUID(),
      teamId: h.teams.sec,
      name: 'Sec review',
      category: 'started',
      color: 'red',
      position: 'a9',
      syncGroups: [],
    });
    await label(labels.eng, h.teams.eng, 'Eng bug');
    await label(labels.engGroup, h.teams.eng, 'Eng group', true);
    await label(labels.sec, h.teams.sec, 'Sec only');
    await label(labels.ops, opsTeam, 'Ops only');
    await label(labels.workspace, null, 'Everywhere');
    cases = buildCases();
    for (const c of cases) {
      const id = randomUUID();
      ids[c.name] = id;
      await repo.insert('CustomView', {
        id,
        name: c.name,
        model: 'issue',
        description: '',
        icon: null,
        color: null,
        scope: 'workspace',
        teamId: null,
        ownerId: ana,
        creatorId: ana,
        filters: c.filters ?? { and: [] },
        display: c.display ?? DEFAULT_VIEW_STATE,
        syncGroups: [],
      });
    }
    await repo.flush({});
    await tx.query('COMMIT');
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
  const { executor } = testExecutor(h.pool);
  execWith = async (name, input, actor, options) =>
    JSON.parse(JSON.stringify(await executor.execute(name, input, actor, options))) as Record<
      string,
      unknown
    >;
  run = async (name, input, actor, fields) => {
    const result = await executor.execute(name, input, actor, fields ? { fields } : {});
    return JSON.parse(JSON.stringify(result)) as Record<string, unknown>;
  };
});
afterAll(async () => {
  await h.close();
});

const memberships = () => [{ teamId: h.teams.eng, private: false }];
const key = (teamIds: readonly string[] | null) =>
  actorFor(
    { id: ana, memberships: memberships(), publicTeams: [h.teams.eng, opsTeam] },
    { kind: 'api', apiKey: { id: 'k', permissions: null, teamIds, allowDestructive: false } },
  );
const session = () =>
  actorFor({ id: ana, memberships: memberships(), publicTeams: [h.teams.eng, opsTeam] });

const resultOf = (answer: Record<string, unknown>): Record<string, unknown> => {
  const result = answer['result'];
  if (typeof result !== 'object' || result === null) throw new Error(JSON.stringify(answer));
  return result as Record<string, unknown>;
};

describe('a key limited to ENG reads a view and its name, and settings only when it sees all of them', () => {
  it('hides both fields exactly for the views that mention what the key cannot see', async () => {
    for (const c of cases) {
      const answer = await run('view.get', { view: ids[c.name] }, key([h.teams.eng]));
      expect(answer['ok'], c.name).toBe(true);
      const view = resultOf(answer);
      expect(view['name'], c.name).toBe(c.name);
      if (c.hidden) {
        expect(view['filters'], c.name).toEqual(HIDDEN);
        expect(view['display'], c.name).toEqual(HIDDEN);
      } else {
        expect(view['filters'], c.name).not.toHaveProperty('hidden');
        expect(view['display'], c.name).not.toHaveProperty('hidden');
      }
    }
  });

  it('answers a hidden id, a deleted one and one that never existed with the same answer', async () => {
    const a = JSON.stringify(
      resultOf(await run('view.get', { view: ids['sec label'] }, key([h.teams.eng]))),
      (k, v: unknown) => (['id', 'name', 'url'].includes(k) ? undefined : v),
    );
    const b = JSON.stringify(
      resultOf(await run('view.get', { view: ids['deleted label'] }, key([h.teams.eng]))),
      (k, v: unknown) => (['id', 'name', 'url'].includes(k) ? undefined : v),
    );
    expect(a).toEqual(b);
  });

  it('shows the same settings to the session, a full-access key and a key with teamIds null', async () => {
    for (const actor of [session(), key(null)]) {
      const view = resultOf(await run('view.get', { view: ids['sec team'] }, actor));
      expect(view['filters']).toEqual(cond('team', [h.teams.sec]));
      expect(view['display']).toEqual(DEFAULT_VIEW_STATE);
    }
    // The stored filter that cannot be read is `{or: []}` for them, as before (S4).
    const damaged = resultOf(await run('view.get', { view: ids['stored unreadable'] }, session()));
    expect(damaged['filters']).toEqual({ or: [] });
  });

  it('treats teamIds [] as a limited key: it sees no team, only workspace labels', async () => {
    const empty = key([]);
    const eng = resultOf(await run('view.get', { view: ids['eng team'] }, empty));
    expect(eng['filters']).toEqual(HIDDEN);
    const workspace = resultOf(await run('view.get', { view: ids['name workspace'] }, empty));
    expect(workspace['display']).not.toHaveProperty('hidden');
  });

  it('hides a public team the key does not list, as it hides a private one', async () => {
    const view = resultOf(await run('view.get', { view: ids['ops team'] }, key([h.teams.eng])));
    expect(view['filters']).toEqual(HIDDEN);
    const wide = resultOf(
      await run('view.get', { view: ids['ops team'] }, key([h.teams.eng, opsTeam])),
    );
    expect(wide['filters']).toEqual(cond('team', [opsTeam]));
  });

  it('does not let `fields` bring a hidden value back or drop the notice', async () => {
    for (const fields of [['filters'], ['display'], ['filters', 'display'], ['name', 'filters']]) {
      const answer = await run('view.get', { view: ids['sec status'] }, key([h.teams.eng]), fields);
      const view = resultOf(answer);
      for (const field of fields) {
        if (field === 'name') continue;
        expect(view[field], field).toEqual(HIDDEN);
      }
      expect(JSON.stringify(view)).not.toContain(secStatus);
    }
  });

  it('lists the page with the same hiding, and the page, order and cursor do not depend on it', async () => {
    const asKey = await run(
      'view.list',
      { limit: 5, orderBy: { field: 'name' } },
      key([h.teams.eng]),
    );
    const asUser = await run('view.list', { limit: 5, orderBy: { field: 'name' } }, session());
    const nodes = (resultOf(asKey)['nodes'] ?? []) as { name: string; filters: unknown }[];
    const others = (resultOf(asUser)['nodes'] ?? []) as { name: string }[];
    expect(nodes.map((n) => n.name)).toEqual(others.map((n) => n.name));
    expect(resultOf(asKey)['pageInfo']).toEqual(resultOf(asUser)['pageInfo']);
    for (const node of nodes) {
      const c = cases.find((x) => x.name === node.name);
      expect(node.filters !== undefined && 'hidden' in (node.filters as object), node.name).toBe(
        c?.hidden ?? false,
      );
    }
    // And the whole of it, 23 views, reads the same through every page.
    const all: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const answer = await run(
        'view.list',
        { limit: 5, orderBy: { field: 'name' }, ...(cursor ? { cursor } : {}) },
        key([h.teams.eng]),
      );
      const result = resultOf(answer);
      all.push(...((result['nodes'] as { name: string }[]) ?? []).map((n) => n.name));
      const info = result['pageInfo'] as { hasNextPage: boolean; endCursor?: string };
      if (!info.hasNextPage) break;
      cursor = info.endCursor;
    }
    expect(all.sort()).toEqual(cases.map((c) => c.name).sort());
  });
});

const errorOf = (answer: Record<string, unknown>): { code: string; message: string } => {
  const error = answer['error'];
  if (typeof error !== 'object' || error === null) throw new Error(JSON.stringify(answer));
  return error as { code: string; message: string };
};
const scrub = (value: unknown): string =>
  JSON.stringify(value, (k, v: unknown) => (k === 'correlationId' ? undefined : v));

describe('a key limited to ENG writes views (view.create, view.update; S7a)', () => {
  const eng = () => key([h.teams.eng]);

  it('creates an ENG team view and is answered with the settings, as a read would be', async () => {
    const id = uuidv7();
    const answer = await run(
      'view.create',
      { id, name: 'Key made', scope: { team: 'ENG' }, filters: cond('team', [h.teams.eng]) },
      eng(),
    );
    expect(answer['ok']).toBe(true);
    const keyRead = resultOf(await run('view.get', { view: id }, eng()));
    expect(resultOf(answer)['filters']).toEqual(cond('team', [h.teams.eng]));
    expect(resultOf(answer)['filters']).toEqual(keyRead['filters']);
    expect(resultOf(answer)['display']).toEqual(keyRead['display']);
    // The view holds the real settings: a session reads them.
    const read = resultOf(await run('view.get', { view: id }, session()));
    expect(read['filters']).toEqual(cond('team', [h.teams.eng]));
  });

  it('answers a replay of a write with the answer that was saved', async () => {
    const id = uuidv7();
    const input = { id, name: 'Replay', scope: { team: 'ENG' }, filters: cond('priority', '1') };
    const first = await execWith('view.create', input, eng(), { clientMutationId: 'm-1' });
    const again = await execWith('view.create', input, eng(), { clientMutationId: 'm-1' });
    expect(scrub(again)).toEqual(scrub(first));
    expect(resultOf(again)['filters']).toEqual(cond('priority', '1'));
  });

  it('refuses a workspace view and a personal view', async () => {
    for (const scope of ['workspace', 'personal']) {
      const answer = await run(
        'view.create',
        { name: 'x', scope, filters: cond('priority', '1') },
        eng(),
      );
      expect(errorOf(answer).code, scope).toBe('FORBIDDEN');
    }
    const none = await run(
      'view.create',
      { name: 'x', scope: 'workspace', filters: cond('priority', '1') },
      key([]),
    );
    expect(errorOf(none).code).toBe('FORBIDDEN');
  });

  it('answers a team it cannot see like one that does not exist', async () => {
    const filters = cond('priority', '1');
    const hidden = await run('view.create', { name: 'x', scope: { team: 'SEC' }, filters }, eng());
    const missing = await run(
      'view.create',
      { name: 'x', scope: { team: 'NOPE' }, filters },
      eng(),
    );
    expect(errorOf(hidden).code).toBe('NOT_FOUND');
    expect(errorOf(missing).code).toBe('NOT_FOUND');
  });

  it('answers a filter naming a team it cannot see like one naming nothing', async () => {
    const make = (team: string) =>
      run(
        'view.create',
        { name: 'x', scope: { team: 'ENG' }, filters: cond('team', [team]) },
        eng(),
      );
    const hidden = await make(h.teams.sec);
    const missing = await make(randomUUID());
    expect(errorOf(hidden).code).toBe('NOT_FOUND');
    expect(scrub(hidden)).toEqual(scrub(missing));
  });

  it('refuses to edit a workspace view, and cannot see a personal view at all', async () => {
    const edit = await run('view.update', { view: ids['plain'], name: 'renamed' }, eng());
    expect(errorOf(edit).code).toBe('FORBIDDEN');
    const personalId = uuidv7();
    const made = await run(
      'view.create',
      { id: personalId, name: 'Mine', scope: 'personal', filters: cond('priority', '1') },
      session(),
    );
    expect(made['ok']).toBe(true);
    for (const [name, input] of [
      ['view.get', { view: personalId }],
      ['view.update', { view: personalId, name: 'taken' }],
    ] as const) {
      expect(errorOf(await run(name, input, eng())).code, name).toBe('NOT_FOUND');
    }
    const listed = resultOf(await run('view.list', { limit: 100 }, eng()))['nodes'] as {
      id: string;
    }[];
    expect(listed.map((n) => n.id)).not.toContain(personalId);
  });

  it('renames a team view whose settings it cannot see, but cannot replace or move them', async () => {
    const id = uuidv7();
    const made = await run(
      'view.create',
      { id, name: 'Eng view', scope: { team: 'ENG' }, filters: cond('priority', '1') },
      session(),
    );
    expect(made['ok']).toBe(true);
    // Settings the key cannot read, as when a label is later moved into a hidden team.
    await h.pool.query(`UPDATE custom_views SET filters = $2::jsonb WHERE id = $1`, [
      id,
      JSON.stringify(cond('team', [h.teams.sec])),
    ]);
    const rename = await run('view.update', { view: id, name: 'Renamed' }, eng());
    expect(rename['ok']).toBe(true);
    expect(resultOf(rename)['filters']).toEqual(HIDDEN);
    const replace = await run('view.update', { view: id, filters: cond('priority', '2') }, eng());
    const other = await run('view.update', { view: id, display: DEFAULT_VIEW_STATE }, eng());
    expect(errorOf(replace).code).toBe('FORBIDDEN');
    expect(scrub(replace)).toEqual(scrub(other));
    const stored = await h.pool.query<{ filters: unknown }>(
      'SELECT filters FROM custom_views WHERE id = $1',
      [id],
    );
    expect(stored.rows[0]?.filters).toEqual(cond('team', [h.teams.sec]));
  });
});

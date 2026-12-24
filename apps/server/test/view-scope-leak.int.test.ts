// PLAN-021 S7a leak test (SPEC-021 §4.4, AC-9, AC-11; permissions.md §5 "Views and defaults"):
// what `view.create` and `view.update` answer when they name a private team, or something only a
// private team has, to a caller who can't see it. Real executor, real handlers, Postgres.
//
// NOT RUN (testing pause; the first run may show setup mistakes). Each test says the change it
// catches:
// - hidden vs made-up ids/keys/names answer the same: drop the `arrayOverlaps(…syncGroups, groups)`
//   condition in `loadScopeLookups` or `lookup` for TeamRef, and the hidden SEC answers differently
//   (or the call succeeds);
// - the limited key cases: drop the key's team condition in `loadScopeLookups` (a public team
//   outside the limit resolves) or `refOutsideKeyTeams`;
// - the Admin case: any "Admins see every team" shortcut in the lookups;
// - sam (a member) sees SEC, so the tests are not a blanket refusal.
import { randomUUID } from 'node:crypto';
import { DEFAULT_VIEW_STATE, type Actor } from '@surface/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let run: (name: string, input: unknown, actor: Actor) => Promise<Record<string, unknown>>;
let executor: ReturnType<typeof testExecutor>['executor'];
const sam = randomUUID(); // member of SEC (private) and ENG
const ana = randomUUID(); // member of ENG only
const root = randomUUID(); // an Admin who is in no team
let secStatus = '';
let secLabel = '';
let secGroup = '';
let deletedGroup = '';

beforeAll(async () => {
  h = await executorHarness();
  secLabel = randomUUID();
  secGroup = randomUUID();
  deletedGroup = randomUUID();
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    for (const [id, name] of [
      [sam, 'sam'],
      [ana, 'ana'],
      [root, 'root'],
    ] as const) {
      await repo.insert('User', { id, email: `${name}@example.com`, name, displayName: name });
    }
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.sec, userId: sam });
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.eng, userId: sam });
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.eng, userId: ana });
    await repo.insert('Label', {
      id: secLabel,
      teamId: h.teams.sec,
      name: 'Sec only label',
      color: 'red',
      isGroup: false,
    });
    await repo.insert('Label', {
      id: secGroup,
      teamId: h.teams.sec,
      name: 'Sec group',
      color: 'red',
      isGroup: true,
    });
    await repo.insert('Label', {
      id: deletedGroup,
      teamId: h.teams.eng,
      name: 'Gone group',
      color: 'red',
      isGroup: true,
    });
    await repo.flush({});
    // Plain SQL: a deleted label is a missing row to the lookups (the sync log isn't under test).
    await client.query('DELETE FROM labels WHERE id = $1', [deletedGroup]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  const { rows } = await h.pool.query<{ id: string }>(
    'SELECT id FROM workflow_statuses WHERE team_id = $1 LIMIT 1',
    [h.teams.sec],
  );
  secStatus = rows[0]?.id ?? '';
  executor = testExecutor(h.pool).executor;
  run = async (name, input, actor) =>
    JSON.parse(JSON.stringify(await executor.execute(name, input, actor))) as Record<
      string,
      unknown
    >;
});
afterAll(async () => {
  await h.close();
});

const eng = () => [{ teamId: h.teams.eng, private: false }];
const callers = {
  member: () => actorFor({ id: ana, memberships: eng(), publicTeams: [h.teams.eng] }),
  admin: () => actorFor({ id: root, role: 'admin', publicTeams: [h.teams.eng] }),
  fullKey: () =>
    actorFor(
      { id: ana, memberships: eng(), publicTeams: [h.teams.eng] },
      {
        kind: 'api',
        apiKey: { id: 'k', permissions: null, teamIds: null, allowDestructive: false },
      },
    ),
  limitedKey: () =>
    actorFor(
      { id: ana, memberships: eng(), publicTeams: [h.teams.eng] },
      {
        kind: 'api',
        apiKey: { id: 'k', permissions: null, teamIds: [h.teams.eng], allowDestructive: false },
      },
    ),
} as const;
const samActor = () =>
  actorFor({
    id: sam,
    memberships: [
      { teamId: h.teams.eng, private: false },
      { teamId: h.teams.sec, private: true },
    ],
    publicTeams: [h.teams.eng],
  });

const cond = (field: string, value: string[]) => ({ field, op: 'in', value });

/** The answer without what varies per call, and with what the caller sent made a placeholder. */
function shape(answer: Record<string, unknown>, sent: string): string {
  const text = JSON.stringify(answer, (key, value: unknown) =>
    key === 'correlationId' ? undefined : value,
  );
  return text.split(sent).join('<sent>');
}

const created = (name: string, scope: unknown, filters?: unknown) => ({
  id: uuidv7(),
  name,
  scope,
  filters: filters ?? { field: 'priority', op: 'eq', value: 1 },
});

describe('view.create naming a private team the caller cannot see (AC-9, AC-11)', () => {
  for (const [who, make] of Object.entries(callers)) {
    it(`answers a hidden SEC like a team that never existed: ${who}`, async () => {
      for (const [hidden, madeUp] of [
        [h.teams.sec, randomUUID()],
        ['SEC', 'ZZZ'],
        ['Security', 'Nowhere'],
      ] as const) {
        const a = await run('view.create', created('a', { team: hidden }), make());
        const b = await run('view.create', created('a', { team: madeUp }), make());
        expect(a['ok']).toBe(false);
        expect(shape(a, hidden).replace(/"id":"[^"]*"/g, '')).toBe(
          shape(b, madeUp).replace(/"id":"[^"]*"/g, ''),
        );
        // Nothing of the real team in the answer unless the caller sent it themselves.
        expect(JSON.stringify(a).split(hidden).join('')).not.toContain('Security');
      }
    });
  }

  it('lets a member of SEC create there, so the refusal is about visibility', async () => {
    const answer = await run('view.create', created('Sam sec', { team: 'SEC' }), samActor());
    expect(answer['ok']).toBe(true);
  });

  it('refuses a public team outside a key’s limit as one that never existed', async () => {
    const key = actorFor(
      { id: ana, memberships: eng(), publicTeams: [h.teams.eng] },
      {
        kind: 'api',
        apiKey: { id: 'k', permissions: null, teamIds: [], allowDestructive: false },
      },
    );
    const a = await run('view.create', created('x', { team: 'ENG' }), key);
    const b = await run('view.create', created('x', { team: 'ZZZ' }), key);
    expect(a['ok']).toBe(false);
    expect(shape(a, 'ENG').replace(/"id":"[^"]*"/g, '')).toBe(
      shape(b, 'ZZZ').replace(/"id":"[^"]*"/g, ''),
    );
  });
});

describe('filters that name something only SEC has (AC-9, AC-11)', () => {
  const unknown = () => randomUUID();
  for (const [who, make] of Object.entries(callers)) {
    it(`answers a hidden status, label and team like ones nobody has: ${who}`, async () => {
      for (const [field, hiddenId] of [
        ['status', secStatus],
        ['labels', secLabel],
        ['team', h.teams.sec],
      ] as const) {
        const madeUp = unknown();
        const a = await run(
          'view.create',
          created('f', 'workspace', cond(field, [hiddenId])),
          make(),
        );
        const b = await run(
          'view.create',
          created('f', 'workspace', cond(field, [madeUp])),
          make(),
        );
        expect(a['ok']).toBe(false);
        expect(shape(a, hiddenId).replace(/"id":"[^"]*"/g, '')).toBe(
          shape(b, madeUp).replace(/"id":"[^"]*"/g, ''),
        );
      }
    });
  }

  it('answers a name only SEC has like a name nobody has, and never names SEC', async () => {
    const display = {
      ...DEFAULT_VIEW_STATE,
      hiddenColumns: { label: ['label:Sec only label'] },
    };
    const nobody = {
      ...DEFAULT_VIEW_STATE,
      hiddenColumns: { label: ['label:Nobody has this'] },
    };
    for (const make of Object.values(callers)) {
      const a = await run('view.create', { ...created('n', 'workspace'), display }, make());
      const b = await run('view.create', { ...created('n', 'workspace'), display: nobody }, make());
      expect(a['ok']).toBe(false);
      expect(shape(a, 'Sec only label').replace(/"id":"[^"]*"/g, '')).toBe(
        shape(b, 'Nobody has this').replace(/"id":"[^"]*"/g, ''),
      );
      expect(JSON.stringify(a)).not.toContain('Security');
    }
  });

  it('does not name SEC when a status name exists in a visible team and in SEC', async () => {
    // The harness gives each team the same default workflow, so every status name is in both.
    const display = {
      ...DEFAULT_VIEW_STATE,
      hiddenColumns: { status: ['status:started:In Progress'] },
    };
    for (const make of [callers.member, callers.admin, callers.fullKey, callers.limitedKey]) {
      const answer = await run(
        'view.create',
        { ...created('s', { team: 'ENG' }), display },
        make(),
      );
      const text = JSON.stringify(answer);
      expect(text).not.toContain('SEC');
      expect(text).not.toContain('Security');
      expect(text).not.toContain(h.teams.sec);
    }
  });
});

describe('view.update naming a private team the caller cannot see', () => {
  it('answers a move into hidden SEC like a move into a team that never existed', async () => {
    for (const make of Object.values(callers)) {
      const made = await run('view.create', created('mv', 'personal'), make());
      expect(made['ok']).toBe(true);
      const viewId = (made['result'] as { id: string }).id;
      for (const [hidden, madeUp] of [
        [h.teams.sec, randomUUID()],
        ['SEC', 'ZZZ'],
      ] as const) {
        const a = await run('view.update', { view: viewId, scope: { team: hidden } }, make());
        const b = await run('view.update', { view: viewId, scope: { team: madeUp } }, make());
        expect(a['ok']).toBe(false);
        expect(shape(a, hidden).replace(/"id":"[^"]*"/g, '')).toBe(
          shape(b, madeUp).replace(/"id":"[^"]*"/g, ''),
        );
      }
    }
  });

  it('answers an edit of a view in SEC like an unknown view for a non-member', async () => {
    const made = await run('view.create', created('in sec', { team: 'SEC' }), samActor());
    const viewId = (made['result'] as { id: string }).id;
    for (const make of Object.values(callers)) {
      const a = await run('view.update', { view: viewId, name: 'x' }, make());
      const unknown = randomUUID();
      const b = await run('view.update', { view: unknown, name: 'x' }, make());
      expect(a['ok']).toBe(false);
      expect(shape(a, viewId)).toBe(shape(b, unknown));
    }
  });

  it('answers a filter naming SEC like one nobody has, on update too', async () => {
    const made = await run('view.create', created('u', 'workspace'), callers.member());
    const viewId = (made['result'] as { id: string }).id;
    const madeUp = randomUUID();
    for (const make of Object.values(callers)) {
      const a = await run(
        'view.update',
        { view: viewId, filters: cond('team', [h.teams.sec]) },
        make(),
      );
      const b = await run('view.update', { view: viewId, filters: cond('team', [madeUp]) }, make());
      expect(a['ok']).toBe(false);
      expect(shape(a, h.teams.sec)).toBe(shape(b, madeUp));
    }
  });
});

describe('a caller who left SEC between resolving the team and taking the lock (item 1)', () => {
  // The step is controlled, not raced: the membership row is removed first and the executor is
  // given an actor built before (still listing SEC in its groups, as a long-lived session does), so
  // the reference resolves and only the fresh read after the lock can refuse.
  it('is refused as a team that never existed, on create and on a move, and writes nothing', async () => {
    const stale = actorFor({
      id: sam,
      memberships: [
        { teamId: h.teams.eng, private: false },
        { teamId: h.teams.sec, private: true },
      ],
      publicTeams: [h.teams.eng],
    });
    const made = await run('view.create', created('mine', 'personal'), stale);
    const viewId = (made['result'] as { id: string }).id;
    await h.pool.query('DELETE FROM team_memberships WHERE team_id = $1 AND user_id = $2', [
      h.teams.sec,
      sam,
    ]);
    try {
      const before = await h.pool.query('SELECT count(*) FROM custom_views');
      const create = await run('view.create', created('late', { team: 'SEC' }), stale);
      const move = await run('view.update', { view: viewId, scope: { team: 'SEC' } }, stale);
      expect(create['ok']).toBe(false);
      expect(move['ok']).toBe(false);
      expect(JSON.stringify(create)).toContain('not found');
      const after = await h.pool.query('SELECT count(*) FROM custom_views');
      expect(after.rows).toEqual(before.rows);
    } finally {
      await h.pool.query('INSERT INTO team_memberships (id, team_id, user_id) VALUES ($1,$2,$3)', [
        randomUUID(),
        h.teams.sec,
        sam,
      ]);
    }
  });

  it('a repeated call after leaving SEC shows no stored result (PLAN-061 S1)', async () => {
    // The owner's access shrank since the first call, so the replay answers `resultOmitted` and
    // never the stored view id or anything else of the first answer.
    const id = uuidv7();
    const input = {
      id,
      name: 'Replay',
      scope: { team: 'SEC' },
      filters: { field: 'priority', op: 'eq', value: 1 },
    };
    // The id is an option of the call, not part of the input (SPEC-061 §4.7).
    const clientMutationId = uuidv7();
    const send = async () =>
      JSON.parse(
        JSON.stringify(
          await executor.execute('view.create', input, samActor(), { clientMutationId }),
        ),
      ) as Record<string, unknown>;
    const first = await send();
    expect(first['ok']).toBe(true);
    await h.pool.query('DELETE FROM team_memberships WHERE team_id = $1 AND user_id = $2', [
      h.teams.sec,
      sam,
    ]);
    try {
      const again = await send();
      expect(again['ok']).toBe(true);
      expect(again['resultOmitted']).toMatchObject({ reason: 'access_changed' });
      expect(again['result']).toBeUndefined();
      expect(JSON.stringify(again)).not.toContain(id);
    } finally {
      await h.pool.query('INSERT INTO team_memberships (id, team_id, user_id) VALUES ($1,$2,$3)', [
        randomUUID(),
        h.teams.sec,
        sam,
      ]);
    }
  });
});

// ADR-0034: a label group id of a display is always checked. A hidden group (SEC's), a deleted one
// and one that never existed give one answer, for both fields of both operations and every kind of
// caller, a limited key included. Catches: a lookup that skips `subGrouping`, `view.update` that
// skips the display check, or a group filter missing in `loadScopeLookups` (the hidden case would
// succeed or differ).
describe('label group ids of a display (ADR-0034)', () => {
  const displayWith = (field: 'grouping' | 'subGrouping', id: string) => ({
    ...DEFAULT_VIEW_STATE,
    [field]: { labelGroup: id },
    ...(field === 'grouping' ? { subGrouping: 'assignee' } : {}),
  });
  const strip = (answer: Record<string, unknown>, id: string) =>
    JSON.stringify(answer, (k, v: unknown) => (k === 'correlationId' ? undefined : v))
      .split(id)
      .join('<id>');
  for (const [who, make] of Object.entries(callers)) {
    for (const field of ['grouping', 'subGrouping'] as const) {
      it(`answers hidden, deleted and made-up groups the same on create and update: ${who} ${field}`, async () => {
        const limited = who === 'limitedKey';
        const made = await run(
          'view.create',
          created('g', limited ? { team: 'ENG' } : 'personal'),
          limited ? callers.member() : make(),
        );
        const viewId = (made['result'] as { id: string } | undefined)?.id;
        const ids = [secGroup, deletedGroup, randomUUID()];
        const sends = {
          create: (id: string) =>
            run(
              'view.create',
              {
                ...created('g', who === 'limitedKey' ? { team: 'ENG' } : 'workspace'),
                display: displayWith(field, id),
              },
              make(),
            ),
          update: (id: string) =>
            run('view.update', { view: viewId, display: displayWith(field, id) }, make()),
        };
        for (const [op, send] of Object.entries(sends)) {
          // (A limited key updates a team view a member made; it can't hold a personal one.)
          if (op === 'update' && viewId === undefined) continue;
          const answers = [];
          for (const id of ids) answers.push(await send(id));
          const shapes = answers.map((a, i) => strip(a, ids[i] ?? ''));
          expect(answers[0]?.['ok'], `${op} ${who}`).toBe(false);
          expect(shapes[1]).toBe(shapes[0]);
          expect(shapes[2]).toBe(shapes[0]);
          expect(shapes[0]).not.toContain('Sec group');
        }
      });
    }
  }

  it('lets a member of SEC use SEC’s group, so the refusal is about visibility', async () => {
    const answer = await run(
      'view.create',
      { ...created('sg', { team: 'SEC' }), display: displayWith('grouping', secGroup) },
      samActor(),
    );
    expect(answer['ok']).toBe(true);
  });
});

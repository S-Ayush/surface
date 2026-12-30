// PLAN-022 S9b leak test (SPEC-022 AC-10, AC-11, E55; permissions.md §5; CLAUDE.md rule 4; rule 7
// of the S4 agreement; not held, plans README §6; Postgres; WRITTEN, NOT RUN in M2's test pause).
// `issue.bulkUpdate` on real SQL, through the executor's API path and its sync path, new calls and
// replays: an issue of the private team SEC that the caller is not in, an issue outside an API
// key's teams, and an unknown identifier all give the same skip (code, message apart from the ref
// as sent, path, count and order); the visible issues of the same call apply; nothing of the hidden
// issues changes; a stored sync result replays identically; a status or label named for an invisible
// issue is never looked up in its team. Members and non-members, a key limited to ENG, a key with
// no teams, and an Admin outside SEC are covered by `callers`.
import { randomUUID } from 'node:crypto';
import { propertyParameters } from '@surface/config/properties';
import { systemActor, type Actor } from '@surface/domain';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
const ana = randomUUID(); // a Member of ENG only
const sam = randomUUID(); // the only member of private SEC
const zoe = randomUUID(); // an Admin, member of ENG only
const engIssues = [uuidv7(), uuidv7()];
const secIssue = uuidv7();
let callers: Record<string, Actor>;

beforeAll(async () => {
  h = await executorHarness();
  executor = testExecutor(h.pool).executor;
  const publicTeams = [h.teams.eng];
  const member = (id: string, teamId: string, isPrivate: boolean, role?: 'admin') => ({
    id,
    memberships: [{ teamId, private: isPrivate }],
    publicTeams,
    ...(role === undefined ? {} : { role }),
  });
  const samActor = actorFor(member(sam, h.teams.sec, true));
  callers = {
    member: samActor,
    nonMember: actorFor(member(ana, h.teams.eng, false)),
    adminOutside: actorFor(member(zoe, h.teams.eng, false, 'admin')),
    keyEng: actorFor(member(sam, h.teams.sec, true), {
      kind: 'api',
      apiKey: { id: 'k1', permissions: null, teamIds: [h.teams.eng], allowDestructive: false },
    }),
    keyNoTeams: actorFor(member(sam, h.teams.sec, true), {
      kind: 'api',
      apiKey: { id: 'k2', permissions: null, teamIds: [], allowDestructive: false },
    }),
  };
  const anaActor = callers['nonMember'];
  if (anaActor === undefined) throw new Error('missing actor');
  for (const [id, team, who] of [
    [engIssues[0], 'ENG', anaActor],
    [engIssues[1], 'ENG', anaActor],
    [secIssue, 'SEC', samActor],
  ] as const) {
    const result = await executor.execute('issue.create', { id, team, title: 'Leak check' }, who);
    if (!result.ok) throw new Error(result.error.message);
  }
});

afterAll(async () => {
  await h.close();
});

interface Answer {
  readonly updated: readonly { id: string; identifier: string }[];
  readonly skipped: readonly {
    index: number;
    issue?: string;
    code: string;
    message: string;
    path?: unknown;
  }[];
}

async function api(who: Actor, updates: object[]): Promise<Answer> {
  const result = await executor.execute('issue.bulkUpdate', { updates }, who);
  if (!result.ok) throw new Error(result.error.message);
  return result.result as Answer;
}

let seq = 0;
async function sync(
  who: Actor,
  updates: object[],
  origin = { clientId: randomUUID(), seq: ++seq },
) {
  const outcome = await executor.executeSynced('issue.bulkUpdate', { updates }, who, origin);
  if (outcome.kind !== 'result') throw new Error(`no result: ${outcome.kind}`);
  return { outcome, origin };
}

/** A skip without the reference as sent and without its message's echo of it. */
const bare = (entry: Answer['skipped'][number], sent: string) => ({
  index: entry.index,
  code: entry.code,
  message: entry.message.replace(sent, '<ref>'),
  path: entry.path,
});

describe('issue.bulkUpdate and what a caller must not learn (AC-10, AC-11)', () => {
  it.each(['nonMember', 'adminOutside', 'keyNoTeams'])(
    'answers an issue %s can not see exactly like an unknown one, and applies the visible ones',
    async (name) => {
      const who = callers[name] as Actor;
      const answer = await api(who, [
        { issue: 'SEC-1', priority: 2 },
        { issue: 'SEC-999', priority: 2 },
        { issue: 'ENG-1', priority: 3 },
      ]);
      const hidden = answer.skipped.find((s) => s.index === 0);
      const unknown = answer.skipped.find((s) => s.index === 1);
      expect(hidden).toBeDefined();
      expect(unknown).toBeDefined();
      if (hidden === undefined || unknown === undefined) return;
      expect(bare(hidden, 'SEC-1')).toEqual({ ...bare(unknown, 'SEC-999'), index: 0 });
      // The same count, in input order; nothing says SEC exists.
      expect(answer.skipped.map((s) => s.index)).toEqual(
        name === 'keyNoTeams' ? [0, 1, 2] : [0, 1],
      );
      expect(JSON.stringify(answer)).not.toMatch(/Leak check/);
    },
  );

  it('gives a member of SEC the real answer, so the hiding above comes from visibility', async () => {
    const answer = await api(callers['member'] as Actor, [{ issue: 'SEC-1', priority: 2 }]);
    expect(answer.skipped).toEqual([]);
    expect(answer.updated.map((u) => u.identifier)).toEqual(['SEC-1']);
  });

  it('names no status or label of an invisible issue’s team, and looks none up there', async () => {
    const who = callers['nonMember'] as Actor;
    const withStatus = await api(who, [{ issue: 'SEC-1', status: 'Todo' }]);
    const unknownIssue = await api(who, [{ issue: 'SEC-999', status: 'Todo' }]);
    expect(bare(withStatus.skipped[0] as never, 'SEC-1')).toEqual(
      bare(unknownIssue.skipped[0] as never, 'SEC-999'),
    );
    const withLabel = await api(who, [{ issue: 'SEC-1', addLabels: ['Secret label'] }]);
    expect(withLabel.skipped[0]?.code).toBe('NOT_FOUND');
    expect(JSON.stringify(withLabel)).not.toContain('Secret label');
  });

  it('writes nothing for an issue it skipped', async () => {
    const before = await h.pool.query('SELECT priority, updated_at FROM issues WHERE id = $1', [
      secIssue,
    ]);
    await api(callers['nonMember'] as Actor, [{ issue: 'SEC-1', priority: 4 }]);
    const after = await h.pool.query('SELECT priority, updated_at FROM issues WHERE id = $1', [
      secIssue,
    ]);
    expect(after.rows).toEqual(before.rows);
  });

  it('is the same for a hidden issue named by identifier and by UUID, and for one unknown id named twice', async () => {
    const who = callers['nonMember'] as Actor;
    const both = await api(who, [
      { issue: 'SEC-1', priority: 1 },
      { issue: secIssue, priority: 1 },
    ]);
    const twice = await api(who, [
      { issue: 'SEC-998', priority: 1 },
      { issue: uuidv7(), priority: 1 },
    ]);
    expect(both.skipped.map((s) => s.code)).toEqual(twice.skipped.map((s) => s.code));
    expect(both.skipped).toHaveLength(2);
  });
});

describe('issue.bulkUpdate over the sync path: a stored skipped result replays identically (AC-12)', () => {
  it('returns the stored result for the same seq, with the same skipped list, running nothing again', async () => {
    const who = callers['nonMember'] as Actor;
    const updates = [
      { issue: 'SEC-1', priority: 2 },
      { issue: 'ENG-2', priority: 3 },
    ];
    const first = await sync(who, updates);
    const again = await executor.executeSynced('issue.bulkUpdate', { updates }, who, first.origin);
    expect(again).toMatchObject({ kind: 'result', replayed: true });
    if (first.outcome.kind !== 'result' || again.kind !== 'result') return;
    expect(again.result).toEqual(first.outcome.result);
    expect(JSON.stringify(first.outcome.result)).not.toContain('SEC-1');
  });

  it('gives the sync result of a hidden issue and an unknown one the same skipped entry', async () => {
    const who = callers['nonMember'] as Actor;
    const hidden = await sync(who, [{ issue: 'SEC-1', priority: 2 }]);
    const unknown = await sync(who, [{ issue: 'SEC-777', priority: 2 }]);
    if (hidden.outcome.kind !== 'result' || unknown.outcome.kind !== 'result') return;
    const skipped = (r: typeof hidden.outcome.result) => ('skipped' in r ? r.skipped : undefined);
    const pick = (list: unknown, sent: string) => JSON.stringify(list).replaceAll(sent, '<ref>');
    expect(pick(skipped(hidden.outcome.result), 'SEC-1')).toEqual(
      pick(skipped(unknown.outcome.result), 'SEC-777'),
    );
  });
});

describe('issue.bulkUpdate: any mix of callers and refs keeps hidden and unknown alike (property)', () => {
  it('never tells an invisible issue from an unknown one, and applies what is visible', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('nonMember', 'adminOutside', 'keyNoTeams', 'keyEng'),
        fc.constantFrom('SEC-1', 'sec-1', secIssue),
        fc.constantFrom('SEC-404', 'sec-404', uuidv7()),
        async (name, hiddenRef, unknownRef) => {
          const who = callers[name] as Actor;
          const answer = await api(who, [
            { issue: hiddenRef, priority: 1 },
            { issue: unknownRef, priority: 1 },
          ]);
          const [a, b] = answer.skipped;
          expect(a?.code).toBe(b?.code);
          expect(a?.path).toEqual(b?.path);
          expect(a?.message.replace(hiddenRef, '<ref>')).toBe(
            b?.message.replace(unknownRef, '<ref>'),
          );
        },
      ),
      propertyParameters({ seed: 20261206, numRuns: 40 }, { full: true }),
    );
  });
});

// SPEC-030, SPEC-032 §6, SPEC-033 §6: the planning references of an element. WRITTEN, NOT RUN.
describe('issue.bulkUpdate: a private team’s cycle, project, milestone and parent', () => {
  const project = uuidv7();
  const milestone = uuidv7();
  let cycle = '';

  async function ok(operation: string, input: object, who: Actor): Promise<void> {
    const result = await executor.execute(operation, input, who);
    if (!result.ok) throw new Error(`${operation}: ${result.error.message}`);
  }

  beforeAll(async () => {
    const sec = callers['member'] as Actor;
    await ok('project.create', { id: project, team: 'SEC', name: 'Operation nightjar' }, sec);
    await ok('milestone.create', { id: milestone, project, name: 'Dawn' }, sec);
    await ok('team.updateCycleSettings', { team: 'SEC', enabled: true }, sec);
    await ok('cycle.tick', { team: 'SEC' }, systemActor());
    const { rows } = await h.pool.query<{ id: string }>(
      'SELECT id FROM cycles WHERE team_id = $1 ORDER BY number LIMIT 1',
      [h.teams.sec],
    );
    cycle = rows[0]?.id ?? '';
  });

  it.each(['nonMember', 'adminOutside', 'keyEng', 'keyNoTeams'])(
    'answers %s exactly as for an unknown reference, and changes nothing',
    async (name) => {
      const who = callers[name] as Actor;
      const cases = [
        ['cycle', cycle, uuidv7()],
        ['project', project, uuidv7()],
        ['project', 'Operation nightjar', 'Operation nowhere'],
        ['milestone', milestone, uuidv7()],
        ['parent', 'SEC-1', 'SEC-999'],
        ['parent', secIssue, uuidv7()],
      ] as const;
      const before = await h.pool.query('SELECT * FROM issues ORDER BY id');
      for (const [field, hidden, unknown] of cases) {
        const [a] = (await api(who, [{ issue: 'ENG-1', [field]: hidden }])).skipped;
        const [b] = (await api(who, [{ issue: 'ENG-1', [field]: unknown }])).skipped;
        expect(a, field).toBeDefined();
        expect(b, field).toBeDefined();
        if (a === undefined || b === undefined) continue;
        expect(bare(a, hidden), field).toEqual(bare(b, unknown));
      }
      const after = await h.pool.query('SELECT * FROM issues ORDER BY id');
      // A key with no teams can't edit ENG-1 either; nobody's call wrote anything.
      expect(after.rows).toEqual(before.rows);
    },
  );
});

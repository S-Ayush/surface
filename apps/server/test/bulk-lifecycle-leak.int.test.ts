// PLAN-022 S11 leak test (SPEC-022 AC-10, AC-11; SPEC-015 §4.3; permissions.md §5; CLAUDE.md
// rule 4; not held, plans README §6; Postgres; WRITTEN, NOT RUN in M2's test pause).
// `issue.bulkDelete` and `issue.bulkRestore` on real SQL, through the executor's API path and its
// sync path: a live, an archived-style and a deleted issue of the private team SEC that the caller
// is not in, an issue outside an API key's teams and an unknown identifier all give the same skip
// (code, message apart from the ref as sent, path, count and order, never the §4.2 lifecycle
// wording); the visible issues of the same call apply; the hidden ones are unchanged; a stored sync
// result replays identically; one invisible issue named by identifier and by UUID is two skips.
// SEC's member gets the real answer, so each answer comes from visibility, not from a broken path.
import { randomUUID } from 'node:crypto';
import { propertyParameters } from '@surface/config/properties';
import type { Actor } from '@surface/domain';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
const ana = randomUUID(); // a Member of ENG only
const zoe = randomUUID(); // an Admin, member of ENG only
const sam = randomUUID(); // the only member of private SEC
const engIssue = uuidv7();
const secLive = uuidv7(); // SEC-1
const secDeleted = uuidv7(); // SEC-2, deleted
let callers: Record<string, Actor>;

beforeAll(async () => {
  h = await executorHarness();
  executor = testExecutor(h.pool).executor;
  const publicTeams = [h.teams.eng];
  const person = (id: string, teamId: string, isPrivate: boolean, role?: 'admin') => ({
    id,
    memberships: [{ teamId, private: isPrivate }],
    publicTeams,
    ...(role === undefined ? {} : { role }),
  });
  const samActor = actorFor(person(sam, h.teams.sec, true));
  const anaActor = actorFor(person(ana, h.teams.eng, false));
  callers = {
    member: samActor,
    nonMember: anaActor,
    adminOutside: actorFor(person(zoe, h.teams.eng, false, 'admin')),
    keyEng: actorFor(person(sam, h.teams.sec, true), {
      kind: 'api',
      apiKey: { id: 'k1', permissions: null, teamIds: [h.teams.eng], allowDestructive: true },
    }),
    keyNoTeams: actorFor(person(sam, h.teams.sec, true), {
      kind: 'api',
      apiKey: { id: 'k2', permissions: null, teamIds: [], allowDestructive: true },
    }),
  };
  for (const [id, team, who] of [
    [engIssue, 'ENG', anaActor],
    [secLive, 'SEC', samActor],
    [secDeleted, 'SEC', samActor],
  ] as const) {
    const made = await executor.execute('issue.create', { id, team, title: 'Leak check' }, who);
    if (!made.ok) throw new Error(made.error.message);
  }
  const gone = await executor.execute('issue.delete', { issue: secDeleted }, samActor);
  if (!gone.ok) throw new Error(gone.error.message);
});

afterAll(async () => {
  await h.close();
});

interface Answer {
  readonly skipped: readonly { index: number; code: string; message: string; path?: unknown }[];
  readonly deleted?: readonly { id: string; identifier: string }[];
  readonly restored?: readonly { id: string; identifier: string }[];
}

async function api(op: 'issue.bulkDelete' | 'issue.bulkRestore', who: Actor, issues: string[]) {
  const result = await executor.execute(op, { issues }, who);
  if (!result.ok) throw new Error(result.error.message);
  return result.result as Answer;
}

/** A skip without the reference as sent and without its message's echo of it. */
const bare = (entry: Answer['skipped'][number] | undefined, sent: string) =>
  entry === undefined
    ? undefined
    : { code: entry.code, message: entry.message.replace(sent, '<ref>'), path: entry.path };

const OPS = ['issue.bulkDelete', 'issue.bulkRestore'] as const;
const HIDDEN = ['nonMember', 'adminOutside', 'keyNoTeams'] as const;

describe('bulk delete and restore: what a caller must not learn (AC-10, AC-11)', () => {
  describe.each(OPS)('%s', (op) => {
    it.each(HIDDEN)(
      'answers a SEC issue (live or deleted) %s can not see exactly like an unknown one',
      async (name) => {
        const who = callers[name] as Actor;
        const answer = await api(op, who, ['SEC-1', 'SEC-2', 'SEC-404']);
        const [live, deleted, unknown] = [0, 1, 2].map((i) =>
          answer.skipped.find((s) => s.index === i),
        );
        expect(bare(live, 'SEC-1')).toEqual(bare(unknown, 'SEC-404'));
        expect(bare(deleted, 'SEC-2')).toEqual(bare(unknown, 'SEC-404'));
        expect(unknown?.code).toBe('NOT_FOUND');
        // Never the lifecycle wording of §4.2, which would tell that the issue exists.
        expect(JSON.stringify(answer)).not.toMatch(
          /deleted more than 30 days|was deleted|archived/,
        );
        expect(JSON.stringify(answer)).not.toContain('Leak check');
      },
    );

    it('treats one invisible issue named by identifier and by UUID as two skips, never a failure', async () => {
      const answer = await api(op, callers['nonMember'] as Actor, ['SEC-1', secLive]);
      expect(answer.skipped.map((s) => s.code)).toEqual(['NOT_FOUND', 'NOT_FOUND']);
    });

    it('applies the visible issues of a mixed call and skips only the hidden ones', async () => {
      const answer = await api(op, callers['nonMember'] as Actor, ['ENG-1', 'SEC-1', 'SEC-404']);
      expect(answer.skipped.map((s) => s.index)).toEqual([1, 2]);
      const done = op === 'issue.bulkDelete' ? answer.deleted : answer.restored;
      expect(done?.map((d) => d.identifier)).toEqual(['ENG-1']);
    });
  });

  it('gives a member of SEC the real answers, so the hiding above is visibility', async () => {
    const member = callers['member'] as Actor;
    const restored = await api('issue.bulkRestore', member, ['SEC-2']);
    expect(restored.skipped).toEqual([]);
    expect(restored.restored?.map((r) => r.identifier)).toEqual(['SEC-2']);
    const deleted = await api('issue.bulkDelete', member, ['SEC-2']);
    expect(deleted.deleted?.map((d) => d.identifier)).toEqual(['SEC-2']);
  });

  it('writes nothing for a skipped issue', async () => {
    const read = () =>
      h.pool.query('SELECT deleted_at, archived_at, updated_at FROM issues WHERE id = $1', [
        secLive,
      ]);
    const before = await read();
    await api('issue.bulkDelete', callers['nonMember'] as Actor, ['SEC-1']);
    await api('issue.bulkRestore', callers['nonMember'] as Actor, ['SEC-1']);
    expect((await read()).rows).toEqual(before.rows);
  });
});

describe('bulk delete and restore over the sync path: a stored result replays identically', () => {
  it.each(OPS)(
    '%s returns the stored result for the same seq, without the hidden ref',
    async (op) => {
      const who = callers['nonMember'] as Actor;
      const origin = { clientId: randomUUID(), seq: 1 };
      const input = { issues: ['SEC-1', 'ENG-1'] };
      const first = await executor.executeSynced(op, input, who, origin);
      const again = await executor.executeSynced(op, input, who, origin);
      expect(first.kind).toBe('result');
      expect(again).toMatchObject({ kind: 'result', replayed: true });
      if (first.kind !== 'result' || again.kind !== 'result') return;
      expect(again.result).toEqual(first.result);
      expect(JSON.stringify(first.result)).not.toContain('SEC-1');
    },
  );
});

describe('bulk delete and restore: any caller and ref mix keeps hidden and unknown alike (property)', () => {
  it('never tells an invisible issue from an unknown one', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...OPS),
        fc.constantFrom('nonMember', 'adminOutside', 'keyNoTeams', 'keyEng'),
        fc.constantFrom('SEC-1', 'sec-2', secLive, secDeleted),
        fc.constantFrom('SEC-404', 'sec-405', uuidv7()),
        async (op, name, hiddenRef, unknownRef) => {
          const answer = await api(op, callers[name] as Actor, [hiddenRef, unknownRef]);
          const [a, b] = answer.skipped;
          expect(a?.code).toBe(b?.code);
          expect(a?.path).toEqual(b?.path);
          expect(a?.message.replace(hiddenRef, '<ref>')).toBe(
            b?.message.replace(unknownRef, '<ref>'),
          );
        },
      ),
      propertyParameters({ seed: 20261207, numRuns: 40 }, { full: true }),
    );
  });
});

// PLAN-022 S28 leak test (SPEC-022 AC-34, §3.11 rule 3; permissions.md §5 rule 4; CLAUDE.md rule 4;
// not held, plans README §6). A context menu runs the same operations as `Mod+K`, so a command
// that names a private-team item the actor cannot see must be answered exactly like one that
// names an id that doesn't exist: the whole answer, `correlationId` aside, and nothing written.
// First rows: team, issue and comment (S31 and S33 add view and favorite). S28 changes no server
// code. NOT RUN: tests are paused (2026-11-30) and Postgres tests wait for the coordinator's turn.
import { randomUUID } from 'node:crypto';
import type { Actor } from '@surface/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;

const ana = randomUUID(); // a Member of ENG only
const zoe = randomUUID(); // an Admin, member of ENG only
const sam = randomUUID(); // the only member of private SEC
let anaActor: Actor;
let zoeActor: Actor;
let samActor: Actor;
/** Sam's own full-access key, limited to ENG: it must not reach SEC either (permissions §3.5). */
let samKeyActor: Actor;

const secIssue = uuidv7();
const secComment = uuidv7();
const SECRET = 'Rotate the leaked signing key';

beforeAll(async () => {
  h = await executorHarness();
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    for (const [id, name] of [
      [ana, 'ana'],
      [zoe, 'zoe'],
      [sam, 'sam'],
    ] as const) {
      await repo.insert('User', {
        id,
        email: `${name}@example.com`,
        name,
        displayName: name,
        role: name === 'zoe' ? 'admin' : 'member',
        syncGroups: [],
      });
    }
    for (const [teamId, userId] of [
      [h.teams.eng, ana],
      [h.teams.eng, zoe],
      [h.teams.sec, sam],
    ] as const) {
      await repo.insert('TeamMembership', { id: randomUUID(), teamId, userId, syncGroups: [] });
    }
    await repo.flush({});
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  const publicTeams = [h.teams.eng];
  anaActor = actorFor({
    id: ana,
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  zoeActor = actorFor({
    id: zoe,
    role: 'admin',
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  samActor = actorFor({
    id: sam,
    memberships: [{ teamId: h.teams.sec, private: true }],
    publicTeams,
  });
  samKeyActor = actorFor(
    { id: sam, memberships: [{ teamId: h.teams.sec, private: true }], publicTeams },
    {
      kind: 'api',
      apiKey: { id: 'key-1', permissions: null, teamIds: [h.teams.eng], allowDestructive: true },
    },
  );
  executor = testExecutor(h.pool).executor;
  const created = await executor.execute(
    'issue.create',
    { id: secIssue, team: 'SEC', title: 'Secret work' },
    samActor,
  );
  if (!created.ok) throw new Error(`issue.create: ${created.error.message}`);
  const commented = await executor.execute(
    'comment.create',
    { id: secComment, issue: secIssue, body: SECRET },
    samActor,
  );
  if (!commented.ok) throw new Error(`comment.create: ${commented.error.message}`);
});
afterAll(async () => {
  await h.close();
});

/**
 * Rows a refused command could leave: the sync log and the issue history (which records the
 * actor and the key that acted; a refused command must write none, `key-1` included).
 */
async function logLength(): Promise<number> {
  const { rows } = await h.pool.query<{ n: number }>(
    'SELECT (SELECT count(*) FROM sync_log)::int + (SELECT count(*) FROM issue_history)::int AS n',
  );
  return rows[0]?.n ?? 0;
}

/** Drops every `correlationId`, at any depth: the one field that may differ between two answers. */
function withoutCorrelationId(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutCorrelationId);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== 'correlationId')
        .map(([key, inner]) => [key, withoutCorrelationId(inner)]),
    );
  }
  return value;
}

/**
 * The whole answer of `operation`, success or failure, as text with `hidden` replaced by `<ref>`,
 * so two answers that differ only in the id they were asked about compare equal.
 */
async function answer(operation: string, input: object, actor: Actor, hidden: string[]) {
  const result = await executor.execute(operation, input, actor);
  const text = JSON.stringify(withoutCorrelationId(result));
  return hidden.reduce((t, word) => t.replaceAll(word, '<ref>'), text);
}

type Row = {
  readonly name: string;
  readonly operation: string;
  /** The input naming `ref` (the item) in the way the menu's command does. */
  readonly input: (ref: string) => object;
  /** Two ways to name the hidden item, each paired with an unknown one in the same form. */
  readonly refs: () => readonly (readonly [secret: string, unknown: string])[];
};

const UNKNOWN_UUID = () => uuidv7();
const doc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const ROWS: readonly Row[] = [
  // Team menu (Team settings, Join team, Leave team).
  ...(['team.update', 'team.join', 'team.leave'] as const).map((operation): Row => ({
    name: `team: ${operation}`,
    operation,
    input: (ref) => (operation === 'team.update' ? { team: ref, name: 'Renamed' } : { team: ref }),
    refs: () => [
      ['SEC', 'ZZZ'],
      [h.teams.sec, UNKNOWN_UUID()],
    ],
  })),
  // Issue menu (the commands of a row: edit, delete, restore).
  ...(
    [
      ['issue.update', (ref: string) => ({ issue: ref, title: 'Leaked' })],
      ['issue.update', (ref: string) => ({ issue: ref, status: 'Done' })],
      ['issue.delete', (ref: string) => ({ issue: ref })],
      ['issue.restore', (ref: string) => ({ issue: ref })],
    ] as const
  ).map(([operation, input]): Row => ({
    name: `issue: ${operation}`,
    operation,
    input,
    refs: () => [
      ['SEC-1', 'ZZZ-1'],
      [secIssue, UNKNOWN_UUID()],
    ],
  })),
  // Comment menu (Edit, Resolve thread, Add reaction, Delete).
  ...(
    [
      [
        'comment.update',
        (ref: string) => ({ comment: ref, baseVersion: 1, body: doc('Leaked edit') }),
      ],
      ['comment.resolve', (ref: string) => ({ comment: ref })],
      ['comment.delete', (ref: string) => ({ comment: ref })],
      ['reaction.set', (ref: string) => ({ comment: ref, emoji: '👀', reacted: true })],
    ] as const
  ).map(([operation, input]): Row => ({
    name: `comment: ${operation}`,
    operation,
    input,
    refs: () => [[secComment, UNKNOWN_UUID()]],
  })),
];

for (const [who, actor] of [
  ['a Member outside SEC', () => anaActor],
  ['an Admin outside SEC', () => zoeActor],
  ['a SEC member’s key limited to ENG', () => samKeyActor],
] as const) {
  describe(`${who} choosing a context-menu command on a private SEC item`, () => {
    for (const row of ROWS) {
      it(`${row.name} answers exactly like an id that doesn't exist, and writes nothing`, async () => {
        const before = await logLength();
        for (const [secret, unknown] of row.refs()) {
          const real = await answer(row.operation, row.input(secret), actor(), [secret]);
          const none = await answer(row.operation, row.input(unknown), actor(), [unknown]);
          expect(real, `${row.operation} ${secret}`).toBe(none);
          expect(real).toContain('NOT_FOUND');
          // Nothing of the private team or its content is in the answer.
          for (const mark of [
            h.teams.sec,
            secIssue,
            secComment,
            SECRET,
            'Security',
            'Secret work',
          ]) {
            if (mark !== secret) expect(real).not.toContain(mark);
          }
        }
        expect(await logLength()).toBe(before);
      });
    }
  });
}

describe('a member of private team SEC (the control)', () => {
  // The same commands work for someone who can see the items, so the answers above come from
  // visibility, not from a broken operation. It makes its own issue and comment, so it does not
  // depend on the order of the tests above or on what they did to the shared SEC items.
  it('can resolve a SEC comment and edit a SEC issue', async () => {
    const issue = uuidv7();
    const comment = uuidv7();
    const created = await executor.execute(
      'issue.create',
      { id: issue, team: 'SEC', title: 'Control issue' },
      samActor,
    );
    expect(created.ok).toBe(true);
    const commented = await executor.execute(
      'comment.create',
      { id: comment, issue, body: 'Control comment' },
      samActor,
    );
    expect(commented.ok).toBe(true);
    const resolve = await executor.execute('comment.resolve', { comment }, samActor);
    expect(resolve.ok).toBe(true);
    const edit = await executor.execute(
      'issue.update',
      { issue, title: 'Control issue, renamed' },
      samActor,
    );
    expect(edit.ok).toBe(true);
  });
});

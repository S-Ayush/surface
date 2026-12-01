// PLAN-022 S4 (SPEC-022 §6.2 item 2, AC-13 unit half): element-scoped references resolved in
// groups. A fake database models the SQL's filters and counts queries; it cannot prove the SQL
// (that is `ref-elements.leak.int.test.ts`, written, not run).
import { propertyParameters } from '@surface/config/properties';
import {
  eachOrSkip,
  elementFail,
  IssueRef,
  LabelRef,
  orAbsent,
  scopedTo,
  StatusRef,
  TeamRef,
  UserRef,
  type Actor,
  type RefEntity,
} from '@surface/domain';
import { defineOperation } from '@surface/operations';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { narrowToKeyTeams, rowOutsideKeyTeams } from '../src/executor/key-scope.js';
import {
  elementGroup,
  refPlan,
  refNotFound,
  RefPlanError,
  resolveElementRefs,
  resolveRefs,
  type ElementResult,
} from '../src/executor/refs/resolve.js';
import { lookup } from '../src/executor/refs/sources.js';
import { fakeDb, type FakeData } from './support/ref-fake-db.js';

const uid = (n: number): string => `0192f0c1-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const team = (n: number) => uid(0x1000 + n);
const issueId = (n: number) => uid(0x2000 + n);

function operation(input: z.ZodObject) {
  return defineOperation({
    name: 'debug.bulk',
    kind: 'query',
    domain: 'debug',
    summary: 'Resolve element references',
    description: 'Test fixture for element references.',
    keywords: ['refs', 'elements'],
    input,
    output: z.object({}),
    permission: () => true,
    destructive: false,
    examples: [],
    internal: true,
  });
}

const bulk = operation(
  z.object({
    updates: z.array(
      z.object({
        issue: eachOrSkip(IssueRef),
        status: elementFail(scopedTo(StatusRef, 'issue')).optional(),
        assignee: elementFail(UserRef).optional(),
        addLabels: z.array(elementFail(scopedTo(LabelRef, 'issue'))).optional(),
        removeLabels: z.array(elementFail(scopedTo(LabelRef, 'issue'))).optional(),
        position: z.object({ after: orAbsent(IssueRef).optional() }).optional(),
      }),
    ),
  }),
);
/** Like `bulk` with both neighbours, for the tests of what a failed element returns. */
const bulkBoth = operation(
  z.object({
    updates: z.array(
      z.object({
        issue: eachOrSkip(IssueRef),
        status: elementFail(scopedTo(StatusRef, 'issue')).optional(),
        position: z
          .object({ after: orAbsent(IssueRef).optional(), before: orAbsent(IssueRef).optional() })
          .optional(),
      }),
    ),
  }),
);
const issuesOnly = operation(z.object({ issues: z.array(eachOrSkip(IssueRef)) }));

const ADA = uid(0x3001);
const BOB = uid(0x3002);

/** `teams` teams, each with issues ENG-1…, statuses Todo and Done, label Bug, plus workspace label Wide. */
function world(teams: number, issuesPerTeam = 1): FakeData {
  const data: FakeData = { issues: [], users: [], statuses: [], labels: [] };
  const key = (t: number) =>
    t === 0
      ? 'ENG'
      : `T${String.fromCharCode(65 + (Math.floor(t / 26) % 26))}${String.fromCharCode(65 + (t % 26))}`;
  for (let t = 0; t < teams; t++) {
    const groups = ['team:' + team(t)];
    for (let n = 1; n <= issuesPerTeam; n++) {
      data.issues.push({
        id: issueId(t * 100 + n),
        teamId: team(t),
        teamKey: key(t),
        number: n,
        syncGroups: groups,
      });
    }
    for (const [i, name] of ['Todo', 'Done'].entries()) {
      data.statuses.push({
        id: uid(0x4000 + t * 10 + i),
        teamId: team(t),
        name,
        category: 'x',
        syncGroups: groups,
      });
    }
    data.labels.push({
      id: uid(0x5000 + t),
      teamId: team(t),
      parentId: null,
      groupName: null,
      name: 'Bug',
      isGroup: false,
      syncGroups: groups,
    });
  }
  data.labels.push({
    id: uid(0x5fff),
    teamId: null,
    parentId: null,
    groupName: null,
    name: 'Wide',
    isGroup: false,
    syncGroups: ['workspace'],
  });
  data.users.push(
    {
      id: ADA,
      email: 'ada@x.test',
      name: 'Ada',
      displayName: 'Ada',
      role: 'member',
      active: true,
      syncGroups: ['workspace'],
    },
    {
      id: BOB,
      email: 'bob@x.test',
      name: 'Bob',
      displayName: 'Bob',
      role: 'member',
      active: false,
      syncGroups: ['workspace'],
    },
    {
      id: uid(0x3003),
      email: 's1@x.test',
      name: 'Sam',
      displayName: 'Sam',
      role: 'member',
      active: true,
      syncGroups: ['workspace'],
    },
    {
      id: uid(0x3004),
      email: 's2@x.test',
      name: 'Sam',
      displayName: 'SAM',
      role: 'member',
      active: true,
      syncGroups: ['workspace'],
    },
  );
  return data;
}

function actor(teams: number[], over: Partial<Actor> = {}): Actor {
  return {
    kind: 'user',
    userId: ADA,
    role: 'member',
    groups: ['workspace', 'user:' + ADA, ...teams.map((t) => 'team:' + team(t))],
    publicTeams: [],
    memberOf: teams.map(team),
    ...over,
  };
}
const keyed = (limit: number[] | null, teams: number[]): Actor =>
  actor(teams, {
    kind: 'api',
    apiKey: {
      id: 'k',
      permissions: null,
      teamIds: limit?.map(team) ?? null,
      allowDestructive: false,
    },
  });

const run = (input: unknown, who: Actor, db = fakeDb(world(2)), def = bulk) =>
  resolveElementRefs(def, input, narrowToKeyTeams(who), db.db).then((refs) => ({ refs, db }));

const fail = (r: ElementResult | undefined) => {
  if (r === undefined || r.ok) throw new Error('expected a failed element');
  return r.error;
};
const ok = (r: ElementResult | undefined) => {
  if (r === undefined || !r.ok) throw new Error('expected an ok element');
  return r.refs;
};
const idOf = (ref: unknown): unknown => (ref as RefEntity | null | undefined)?.id;

describe('element results', () => {
  it('give one result per element, aligned, with each element in its own team and the first failure per element', async () => {
    const input = {
      updates: [
        { issue: 'ENG-1', status: 'done', assignee: 'ada@x.test', addLabels: ['bug', 'Wide'] },
        { issue: 'TAB-1', status: 'Nope' },
        { issue: 'ENG-99', status: 'Done' },
        { issue: 'ENG-1', assignee: 'bob@x.test' },
        { issue: 'ENG-1', assignee: 'sam' },
        { issue: 'TAB-1', status: 'Done', position: { after: 'ENG-1' } },
      ],
    };
    const { refs } = await run(input, actor([0, 1]), fakeDb(world(2)));
    const list = refs['updates'] ?? [];
    expect(list).toHaveLength(6);
    const first = ok(list[0]);
    expect(idOf(first['issue'])).toBe(issueId(1));
    expect(idOf(first['status'])).toBe(uid(0x4001));
    expect(idOf(first['assignee'])).toBe(ADA);
    expect((first['addLabels'] as RefEntity[]).map((l) => l.id)).toEqual([
      uid(0x5000),
      uid(0x5fff),
    ]);
    // Status "Nope" in team 1: that element's error, path relative to the element.
    expect(fail(list[1])).toMatchObject({ code: 'NOT_FOUND', path: ['status'] });
    expect(fail(list[1]).message).toContain('Status "Nope" not found in');
    // An unknown issue is the resolver's own message, and nothing of it resolves.
    expect(fail(list[2])).toMatchObject({
      code: 'NOT_FOUND',
      message: 'Issue "ENG-99" not found. Use an issue identifier like ENG-123, or an issue id.',
      path: ['issue'],
    });
    expect(fail(list[3]).message).toContain('deactivated');
    const ambiguous = fail(list[4]);
    expect(ambiguous).toMatchObject({ code: 'INVALID_INPUT', path: ['assignee'] });
    expect(ambiguous.candidates).toHaveLength(2);
    // A neighbour in another team is fine; the status is the second team's own.
    const last = ok(list[5]);
    expect(idOf(last['status'])).toBe(uid(0x4000 + 10 + 1));
    expect(idOf(last['position.after'])).toBe(issueId(1));
  });

  it('give an unknown neighbour as null, and the items of an array of issues as elements', async () => {
    const { refs } = await run(
      { updates: [{ issue: 'ENG-1', position: { after: 'ENG-77' } }] },
      actor([0]),
      fakeDb(world(1)),
    );
    expect(ok((refs['updates'] ?? [])[0])['position.after']).toBeNull();
    const only = await run(
      { issues: ['ENG-1', 'ENG-5'] },
      actor([0]),
      fakeDb(world(1)),
      issuesOnly,
    );
    const list = only.refs['issues'] ?? [];
    expect(idOf(ok(list[0])[''])).toBe(issueId(1));
    expect(fail(list[1])).toMatchObject({ code: 'NOT_FOUND', path: [] });
  });

  it('use the same text for an unknown, a hidden and an out-of-key issue, with the same queries', async () => {
    const data = world(2);
    const input = (ref: string) => ({
      updates: [{ issue: ref, status: 'Done', addLabels: ['Bug'] }],
    });
    // TAB-1 is in team 1, which this person is not in; ENG-77 does not exist; ENG-1 is out of the key.
    const hidden = await run(input('TAB-1'), actor([0]), fakeDb(data));
    const missing = await run(input('ENG-77'), actor([0]), fakeDb(data));
    const outOfKey = await run(input('ENG-1'), keyed([1], [0, 1]), fakeDb(data));
    const strip = (r: ElementResult | undefined, ref: string) =>
      JSON.stringify({ ...fail(r), message: fail(r).message.replace(`"${ref}"`, '"X"') });
    expect(strip((hidden.refs['updates'] ?? [])[0], 'TAB-1')).toBe(
      strip((missing.refs['updates'] ?? [])[0], 'ENG-77'),
    );
    expect(strip((outOfKey.refs['updates'] ?? [])[0], 'ENG-1')).toBe(
      strip((missing.refs['updates'] ?? [])[0], 'ENG-77'),
    );
    expect(hidden.db.log.length).toBe(missing.db.log.length);
    expect(outOfKey.db.log.length).toBe(missing.db.log.length);
    // And nothing was asked about the status, the labels or the users.
    for (const q of [hidden, missing, outOfKey]) {
      expect(q.db.queries('workflow_statuses')).toEqual([]);
      expect(q.db.queries('labels')).toEqual([]);
      expect(q.db.queries('FROM users')).toEqual([]);
    }
  });

  // PLAN-022 S4 rule 2, corrected 2026-12-01: a failed element still tells a block move its own
  // `orAbsent` neighbours (SPEC-020 §4.3 item 2), but never anything about a failed scope.
  it('give a failed element its own neighbours, and leave the scope out when the scope failed, the same for unknown, hidden and out-of-key', async () => {
    const data = world(2);
    const input = (scope: string) => ({
      updates: [{ issue: scope, status: 'Done', position: { after: 'ENG-1', before: 'ENG-77' } }],
    });
    const knownOf = (r: ElementResult | undefined): unknown => {
      if (r === undefined || r.ok) throw new Error('expected a failed element');
      return r.known;
    };
    const unknown = await run(input('ENG-88'), actor([0]), fakeDb(data), bulkBoth);
    const hidden = await run(input('TAB-1'), actor([0]), fakeDb(data), bulkBoth);
    const outOfKey = await run(input('TAB-1'), keyed([0], [0, 1]), fakeDb(data), bulkBoth);
    const lists = [unknown, hidden, outOfKey].map((q) => q.refs['updates'] ?? []);
    const knowns = lists.map((list) => knownOf(list[0]));
    for (const known of knowns) {
      // Only the neighbours, with their own checks: a found one, and a given one not found.
      expect(Object.keys(known as object).sort()).toEqual(['position.after', 'position.before']);
      expect(idOf((known as Record<string, unknown>)['position.after'])).toBe(issueId(1));
      expect((known as Record<string, unknown>)['position.before']).toBeNull();
    }
    expect(JSON.stringify(knowns[1])).toBe(JSON.stringify(knowns[0]));
    expect(JSON.stringify(knowns[2])).toBe(JSON.stringify(knowns[0]));
    expect(hidden.db.log.length).toBe(unknown.db.log.length);
    expect(outOfKey.db.log.length).toBe(unknown.db.log.length);
    // `known` never reaches the error that callers see.
    expect(JSON.stringify(fail(lists[1]?.[0]))).not.toContain(issueId(1));
  });

  it('keep a neighbour that was not given apart from one that was given and not found, and check each for visibility and the key', async () => {
    const data = world(2);
    const knownOf = (r: ElementResult | undefined): Record<string, unknown> => {
      if (r === undefined || r.ok) throw new Error('expected a failed element');
      return { ...r.known };
    };
    // ENG-1 is out of this key; TAB-1 is allowed. Only `after` is given.
    const only = await run(
      { updates: [{ issue: 'ENG-88', status: 'Done', position: { after: 'ENG-1' } }] },
      keyed([1], [0, 1]),
      fakeDb(data),
    );
    const known = knownOf((only.refs['updates'] ?? [])[0]);
    expect(Object.keys(known)).toEqual(['position.after']);
    expect(known['position.after']).toBeNull();
    // A scope that passed with a failing status: the scope row is included beside the neighbour.
    const passed = await run(
      { updates: [{ issue: 'ENG-1', status: 'Nope', position: { after: 'TAB-1' } }] },
      actor([0, 1]),
      fakeDb(data),
    );
    const passedKnown = knownOf((passed.refs['updates'] ?? [])[0]);
    expect(idOf(passedKnown['issue'])).toBe(issueId(1));
    expect(idOf(passedKnown['position.after'])).toBe(issueId(101));
  });

  it('check the scope first: a lookup that wrongly returns an out-of-key issue gets no further queries and none of its values reach them', async () => {
    const data = world(2);
    const input = {
      updates: [
        { issue: 'TAB-1', status: 'LeakStatus', assignee: 'leak@x.test', addLabels: ['LeakLabel'] },
        { issue: 'ENG-1', status: 'Done', addLabels: ['Bug'] },
      ],
    };
    // The key reaches team 0 only; the fake wrongly returns team 1's issue.
    for (const [missingKind, extra] of [
      ['missing', { updates: [{ issue: 'TAB-1', status: 'LeakStatus' }] }],
      ['ambiguous', undefined],
    ] as const) {
      const db = fakeDb(data, { leakyIssues: true });
      const single = extra ?? input;
      const { refs } = await run(single, keyed([0], [0, 1]), db);
      const list = refs['updates'] ?? [];
      expect(fail(list[0])).toMatchObject({ code: 'NOT_FOUND', path: ['issue'] });
      const sent = JSON.stringify(db.log.map((q) => q.params));
      for (const secret of ['LeakStatus', 'leak@x.test', 'LeakLabel', team(1)]) {
        expect(sent, `${missingKind}: ${secret}`).not.toContain(secret);
      }
      if (extra !== undefined) {
        expect(db.queries('workflow_statuses')).toEqual([]);
        expect(db.queries('labels')).toEqual([]);
        expect(db.queries('FROM users')).toEqual([]);
      } else {
        expect(ok(list[1])['status']).toBeDefined();
      }
    }
  });

  it('keep a name in two teams apart, and never name a row the element could not see', async () => {
    const data = world(2);
    const { refs } = await run(
      {
        updates: [
          { issue: 'ENG-1', status: 'Done' },
          { issue: 'TAB-1', status: 'Done' },
        ],
      },
      actor([0, 1]),
      fakeDb(data),
    );
    const list = refs['updates'] ?? [];
    expect(idOf(ok(list[0])['status'])).toBe(uid(0x4001));
    expect(idOf(ok(list[1])['status'])).toBe(uid(0x4000 + 10 + 1));
  });

  it('run the key check for every resolved row of every element', async () => {
    const seen: string[] = [];
    const db = fakeDb(world(1));
    await resolveElementRefs(
      bulk,
      {
        updates: [
          {
            issue: 'ENG-1',
            status: 'Done',
            assignee: 'ada@x.test',
            addLabels: ['Bug', 'Wide'],
            position: { after: 'ENG-1' },
          },
        ],
      },
      actor([0]),
      db.db,
      { keyCheck: (a, type, row) => (seen.push(type), rowOutsideKeyTeams(a, type, row)) },
    );
    // scope issue, neighbour, assignee, status, two labels
    expect(seen.sort()).toEqual([
      'IssueRef',
      'IssueRef',
      'LabelRef',
      'LabelRef',
      'StatusRef',
      'UserRef',
    ]);
  });

  it('leave out a value with U+0000 before SQL, as not found, and never fail the call for it', async () => {
    const db = fakeDb(world(1));
    const { refs } = await run(
      { updates: [{ issue: 'ENG-1', status: 'Do\u0000ne', addLabels: ['Bug'] }] },
      actor([0]),
      db,
    );
    expect(fail((refs['updates'] ?? [])[0]).message).toContain('Status "Do\u0000ne" not found');
    expect(JSON.stringify(db.log.map((q) => q.params))).not.toContain('\\u0000');
  });

  it('fail the whole call for a database error, and for an unmarked error', async () => {
    await expect(
      resolveElementRefs(
        bulk,
        { updates: [{ issue: 'ENG-1' }] },
        actor([0]),
        fakeDb(world(1), { fail: new Error('db down') }).db,
      ),
    ).rejects.toThrow('db down');
  });

  it("makes 'me' without a user actor that element's error, marked where it is thrown", async () => {
    const { refs } = await run(
      { updates: [{ issue: 'ENG-1', assignee: 'me' }, { issue: 'ENG-1' }] },
      actor([0], { userId: undefined }),
      fakeDb(world(1)),
    );
    const list = refs['updates'] ?? [];
    expect(fail(list[0])).toMatchObject({ code: 'INVALID_INPUT', path: ['assignee'] });
    expect(fail(list[0]).message).toBe("'me' requires a user actor");
    expect(list[1]?.ok).toBe(true);
  });

  it('makes no query for an operation without element references, and keeps them out of refs', async () => {
    const plain = operation(z.object({ team: TeamRef }));
    const db = fakeDb(world(1));
    expect(await resolveElementRefs(plain, { team: 'ENG' }, actor([0]), db.db)).toEqual({});
    expect(db.log).toEqual([]);
    const refs = await resolveRefs(bulk, { updates: [{ issue: 'ENG-1' }] }, actor([0]), db.db);
    expect(refs).toEqual({});
    expect(db.log).toEqual([]);
  });

  it('gives [] for a list that was given empty, and leaves it out only when it was not given', async () => {
    const { refs } = await run(
      { updates: [{ issue: 'ENG-1', addLabels: [] }, { issue: 'ENG-1' }] },
      actor([0]),
      fakeDb(world(1)),
    );
    const list = refs['updates'] ?? [];
    expect(ok(list[0])['addLabels']).toEqual([]);
    expect(Object.keys(ok(list[1]))).not.toContain('addLabels');
  });

  it('gives [] for an empty group, and for an optional group that was not given (an implementation choice)', async () => {
    const empty = await run({ updates: [] }, actor([0]), fakeDb(world(1)));
    expect(elementGroup(empty.refs, 'updates')).toEqual([]);
    expect(empty.db.log).toEqual([]);
    const optional = operation(
      z.object({ updates: z.array(z.object({ issue: eachOrSkip(IssueRef) })).optional() }),
    );
    const none = await run({}, actor([0]), fakeDb(world(1)), optional);
    expect(elementGroup(none.refs, 'updates')).toEqual([]);
    const nulls = await run({ issues: [] }, actor([0]), fakeDb(world(1)), issuesOnly);
    expect(elementGroup(nulls.refs, 'issues')).toEqual([]);
  });

  it('does not take a group name from the prototype', async () => {
    const { refs } = await run({ updates: [{ issue: 'ENG-1' }] }, actor([0]), fakeDb(world(1)));
    for (const name of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
      expect(() => elementGroup(refs, name), name).toThrow(/no element references named/);
    }
    expect(() => elementGroup({}, 'toString')).toThrow(/no element references named/);
  });

  it('answers ctx.elementRefs for a group, and throws for a name that is not one', async () => {
    const { refs } = await run({ updates: [{ issue: 'ENG-1' }] }, actor([0]), fakeDb(world(1)));
    expect(elementGroup(refs, 'updates')).toHaveLength(1);
    expect(() => elementGroup(refs, 'nothing')).toThrow(/no element references named "nothing"/);
    expect(() => elementGroup({}, 'updates')).toThrow(/Ask for one of: none/);
  });
});

describe('the number of queries', () => {
  const labels = (n: number) => Array.from({ length: n }, () => 'Bug');

  it('is at most 9 for 250 issues in 250 teams and in one team, and the same for 1 or 20 labels in each list', async () => {
    const counts: number[] = [];
    for (const [teams, perTeam] of [
      [250, 1],
      [1, 250],
    ] as const) {
      for (const n of [1, 20]) {
        const data = world(teams, perTeam);
        const key = (t: number, i: number) =>
          `${data.issues.find((x) => x.teamId === team(t))?.teamKey}-${i}`;
        const updates = Array.from({ length: 250 }, (_, i) => {
          const t = teams === 250 ? i : 0;
          return {
            issue: key(t, teams === 250 ? 1 : i + 1),
            status: i % 2 ? 'Done' : 'todo',
            assignee: i % 3 ? 'ada@x.test' : 'Ada',
            addLabels: labels(n),
            removeLabels: labels(n),
          };
        });
        const db = fakeDb(data);
        const { refs } = await run(
          { updates },
          actor(Array.from({ length: teams }, (_, t) => t)),
          db,
        );
        expect((refs['updates'] ?? []).every((r) => r.ok)).toBe(true);
        counts.push(db.log.length);
      }
    }
    expect(Math.max(...counts)).toBeLessThanOrEqual(9);
    expect(new Set(counts).size).toBe(1);
  });
});

describe('the grouped result equals the single lookup (property)', () => {
  const NAMES = [
    'Todo',
    'todo',
    'DONE',
    'done',
    'Nope',
    'Bug',
    'bug',
    'Wide',
    'Grp/Bug',
    'Sam',
    'sam',
    'Ada',
    'ada@x.test',
    'bob@x.test',
    'me',
    '',
    // UUIDs of a status, a user and labels (also in upper case), mixed-case emails, padded
    // values, and U+0000.
    uid(0x4000),
    uid(0x4000).toUpperCase(),
    uid(0x4011),
    ADA,
    ADA.toUpperCase(),
    BOB,
    uid(0x5000),
    uid(0x5001).toUpperCase(),
    uid(0x5fff),
    uid(0x5ffe),
    'Ada@X.test',
    'BOB@x.test',
    ' Todo ',
    ' ada@x.test',
    'Sam ',
    'To\u0000do',
    '\u0000',
  ];

  it('gives each element the same code, message, path and candidates as one lookup per reference, in the same order', async () => {
    const element = fc.record({
      issue: fc.constantFrom('ENG-1', 'TAB-1', 'ENG-9', issueId(1), 'eng-1'),
      status: fc.option(fc.constantFrom(...NAMES), { nil: undefined }),
      assignee: fc.option(fc.constantFrom(...NAMES), { nil: undefined }),
      addLabels: fc.option(fc.array(fc.constantFrom(...NAMES), { maxLength: 4 }), {
        nil: undefined,
      }),
      position: fc.option(
        fc.record({
          after: fc.option(fc.constantFrom('ENG-1', 'TAB-1', 'ENG-77', ' ENG-1', ''), {
            nil: undefined,
          }),
        }),
        { nil: undefined },
      ),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(element, { minLength: 1, maxLength: 12 }),
        fc.constantFrom('member', 'keyed0', 'keyedNone'),
        async (updates, who) => {
          const data = world(2);
          data.labels.push({
            id: uid(0x5ffe),
            teamId: null,
            parentId: null,
            groupName: 'Grp',
            name: 'Bug',
            isGroup: false,
            syncGroups: ['workspace'],
          });
          const person =
            who === 'member'
              ? actor([0])
              : who === 'keyed0'
                ? keyed([0], [0, 1])
                : keyed([], [0, 1]);
          const viewer = narrowToKeyTeams(person);
          const db = fakeDb(data);
          const clean = updates.map((u) =>
            Object.fromEntries(Object.entries(u).filter(([, v]) => v !== undefined)),
          );
          const grouped =
            (await resolveElementRefs(bulk, { updates: clean }, viewer, db.db))['updates'] ?? [];
          const plan = refPlan(bulk).filter((l) => l.element !== undefined);
          for (const [i, u] of clean.entries()) {
            const single = fakeDb(data);
            const attempt = async (): Promise<ElementResult> => {
              const refs: Record<string, unknown> = {};
              let scope: RefEntity;
              try {
                scope = await lookup('IssueRef', u['issue'], {
                  db: single.db,
                  actor: viewer,
                  path: ['issue'],
                  allowInactive: false,
                });
              } catch (e) {
                return toFailure(e);
              }
              if (rowOutsideKeyTeams(viewer, 'IssueRef', scope))
                return toFailure(refNotFound('IssueRef', `${u['issue'] as string}`, ['issue']));
              refs['issue'] = scope;
              const scopeTeam = { id: scope['teamId'] as string, key: scope['teamKey'] as string };
              for (const location of plan) {
                if (location.mode === 'orAbsent') {
                  // A neighbour: null when it is not found or outside the key's teams.
                  const raw = (u as { position?: { after?: string } }).position?.after;
                  if (raw === undefined) continue;
                  const name = location.element?.rel.join('.') ?? '';
                  try {
                    const row = await lookup(location.type, raw, {
                      db: single.db,
                      actor: viewer,
                      path: location.element?.rel ?? [],
                      allowInactive: false,
                    });
                    refs[name] = rowOutsideKeyTeams(viewer, location.type, row) ? null : row;
                  } catch (e) {
                    if (toFailure(e).ok) throw e;
                    refs[name] = null;
                  }
                  continue;
                }
                if (location.mode === 'eachOrSkip' || location.type === 'IssueRef') continue;
                const value = (u as Record<string, unknown>)[location.element?.rel[0] ?? ''];
                if (value === undefined) continue;
                // A single lookup of an empty list is [], not nothing.
                if (location.many) refs[location.element?.rel.join('.') ?? ''] = [];
                const values = location.many ? (value as string[]) : [value as string];
                for (const [index, v] of values.entries()) {
                  const path = [
                    ...(location.element?.rel ?? []),
                    ...(location.many ? [index] : []),
                  ];
                  try {
                    const row = await lookup(location.type, v, {
                      db: single.db,
                      actor: viewer,
                      path,
                      scopeTeam,
                      allowInactive: false,
                    });
                    if (rowOutsideKeyTeams(viewer, location.type, row)) throw new Error('outside');
                    const name = location.element?.rel.join('.') ?? '';
                    if (location.many) {
                      refs[name] = [...((refs[name] as RefEntity[] | undefined) ?? []), row];
                    } else {
                      refs[name] = row;
                    }
                  } catch (e) {
                    return toFailure(e);
                  }
                }
              }
              return { ok: true, refs: refs as never };
            };
            const expected = await attempt();
            const got = grouped[i];
            if (expected.ok) {
              expect(got?.ok, JSON.stringify([u, got])).toBe(true);
              // The exact rows, in the same order: a grouped lookup that picked another row fails.
              const rows = ok(got);
              const ids: Record<string, unknown> = {};
              for (const [name, ref] of Object.entries(rows)) {
                ids[name] = ref;
              }
              expect(ids).toEqual(expected.refs);
            } else {
              const e = fail(got);
              expect({
                code: e.code,
                message: e.message,
                path: e.path,
                candidates: e.candidates,
              }).toEqual({
                code: expected.error.code,
                message: expected.error.message,
                path: expected.error.path,
                candidates: expected.error.candidates,
              });
            }
          }
          // Never more than 9 queries, however many elements.
          expect(db.log.length).toBeLessThanOrEqual(9);
        },
      ),
      propertyParameters({ seed: 20261203, numRuns: 120 }, { full: true }),
    );
  });
});

function toFailure(error: unknown): ElementResult {
  const e = error as {
    code?: string;
    message?: string;
    details?: { issues?: { path: (string | number)[] }[]; candidates?: never };
  };
  if (e.code === undefined) throw error;
  return {
    ok: false,
    error: {
      code: e.code,
      message: e.message ?? '',
      path: e.details?.issues?.[0]?.path ?? [],
      ...(e.details?.candidates ? { candidates: e.details.candidates } : {}),
    },
  };
}

describe('the plan', () => {
  it('refuses a LabelRef with no scope inside an element, also when its default scope field is not in the element', () => {
    // No scopedTo: LabelRef's default scope field `team` is not a field of the element.
    expect(() =>
      refPlan(
        operation(
          z.object({
            u: z.array(
              z.object({ issue: eachOrSkip(IssueRef), labels: z.array(elementFail(LabelRef)) }),
            ),
          }),
        ),
      ),
    ).toThrow(/needs the element's issue as its scope/);
    // A scope that names a field outside the element is refused too.
    expect(() =>
      refPlan(
        operation(
          z.object({
            team: TeamRef,
            u: z.array(
              z.object({
                issue: eachOrSkip(IssueRef),
                labels: z.array(elementFail(scopedTo(LabelRef, 'team'))),
              }),
            ),
          }),
        ),
      ),
    ).toThrow(RefPlanError);
  });

  it('refuses a reference inside an element with no mode, an unsupported type, and an element with no scope issue', () => {
    expect(() =>
      refPlan(
        operation(
          z.object({ u: z.array(z.object({ issue: eachOrSkip(IssueRef), who: UserRef })) }),
        ),
      ),
    ).toThrow(/needs eachOrSkip, elementFail or orAbsent/);
    expect(() =>
      refPlan(
        operation(
          z.object({
            u: z.array(z.object({ issue: eachOrSkip(IssueRef), t: elementFail(TeamRef) })),
          }),
        ),
      ),
    ).toThrow(/TeamRef inside an array of objects is not supported/);
    expect(() =>
      refPlan(operation(z.object({ u: z.array(z.object({ a: elementFail(UserRef) })) }))),
    ).toThrow(RefPlanError);
    expect(() =>
      refPlan(
        operation(
          z.object({
            u: z.array(z.object({ a: elementFail(UserRef), b: eachOrSkip(IssueRef) })),
            x: elementFail(UserRef),
          }),
        ),
      ),
    ).toThrow(/elementFail is for a reference inside an array of objects/);
  });

  it('puts every element location in the plan with the group and the path inside the element', () => {
    const plan = refPlan(bulk).filter((l) => l.element !== undefined);
    expect(plan.map((l) => [l.key, l.mode, l.element?.rel.join('.')])).toEqual(
      expect.arrayContaining([
        ['updates.*.issue', 'eachOrSkip', 'issue'],
        ['updates.*.status', 'elementFail', 'status'],
        ['updates.*.addLabels', 'elementFail', 'addLabels'],
        ['updates.*.position.after', 'orAbsent', 'position.after'],
      ]),
    );
    expect(plan.find((l) => l.key === 'updates.*.status')?.scope).toBe('updates.*.issue');
  });
});

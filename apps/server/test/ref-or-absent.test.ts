// PLAN-020 S7: `orAbsent` references (SPEC-003 §4, SPEC-020 §4.3 item 2, E6, AC-11, AC-14,
// SPEC-022 AC-13's single-reference part). Unit test: a fake database models the issue lookup's
// visibility filter (`sync_groups && $groups`, `team_id = ANY($keyTeams)`) and counts queries.
import {
  IssueRef,
  orAbsent,
  SURFACE_REF_MODE_KEY,
  TeamRef,
  StatusRef,
  UserRef,
  type Actor,
} from '@surface/domain';
import { ALL_OPERATIONS, defineOperation } from '@surface/operations';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SurfaceError } from '../src/executor/errors.js';
import { narrowToKeyTeams, refOutsideKeyTeams } from '../src/executor/key-scope.js';
import {
  refPlan,
  RefPlanError,
  resolveRefs,
  type RefLocation,
} from '../src/executor/refs/resolve.js';

const ENG = '0192f0c1-0000-7000-8000-00000000e001';
const PRV = '0192f0c1-0000-7000-8000-00000000e002';
const PRV_ISSUE = '0192f0c1-0000-7000-8000-0000000000a2';
const ENG_ISSUE = '0192f0c1-0000-7000-8000-0000000000a1';
const UNKNOWN = '0192f0c1-0000-7000-8000-0000000000ff';

interface IssueRow {
  id: string;
  teamId: string;
  teamKey: string;
  number: number;
  syncGroups: string[];
}

const ISSUES: IssueRow[] = [
  { id: ENG_ISSUE, teamId: ENG, teamKey: 'ENG', number: 1, syncGroups: ['team:' + ENG] },
  { id: PRV_ISSUE, teamId: PRV, teamKey: 'PRV', number: 1, syncGroups: ['team:' + PRV] },
];

/**
 * The issue lookup of `refs/sources.ts`, in memory. `leakyVisibility` simulates a SQL bug that
 * returns rows both the group filter and the key's team filter should hide. It must switch off
 * both: a key's narrowed groups already hide another team's issue, so with only the team filter
 * off the row never leaves the lookup and the later checks (the or-absent drop in `resolve.ts`
 * and the executor's `refOutsideKeyTeams` backstop) would not be reached.
 */
function fakeDb(options: { leakyVisibility?: boolean; fail?: Error } = {}) {
  const queries: unknown[][] = [];
  const db = {
    query: (_sql: string, params: unknown[]) => {
      queries.push(params);
      if (options.fail) return Promise.reject(options.fail);
      const [first, groups, keyTeams, number] = params as [
        string,
        string[] | null,
        string[] | null,
        number | undefined,
      ];
      const rows = ISSUES.filter(
        (row) =>
          (number === undefined
            ? row.id === first
            : row.teamKey === first && row.number === number) &&
          (options.leakyVisibility ||
            ((groups === null || row.syncGroups.some((g) => groups.includes(g))) &&
              (keyTeams === null || keyTeams.includes(row.teamId)))),
      );
      return Promise.resolve({ rows });
    },
  };
  return { db: db as never, queries };
}

function actor(over: Partial<Actor> = {}): Actor {
  return {
    kind: 'user',
    userId: 'u1',
    role: 'member',
    groups: ['workspace', 'user:u1', 'team:' + ENG],
    publicTeams: [],
    memberOf: [ENG],
    ...over,
  };
}

const keyed = (teamIds: string[] | null, over: Partial<Actor> = {}): Actor =>
  actor({
    kind: 'api',
    apiKey: { id: 'k1', permissions: null, teamIds, allowDestructive: false },
    ...over,
  });

function operation(input: z.ZodObject) {
  return defineOperation({
    name: 'debug.refs',
    kind: 'query',
    domain: 'debug',
    summary: 'Resolve references',
    description: 'Test fixture for lenient references.',
    keywords: ['refs', 'lenient'],
    input,
    output: z.object({}),
    permission: () => true,
    destructive: false,
    examples: [],
    internal: true,
  });
}

const NEIGHBOURS = z.object({
  issue: IssueRef,
  after: orAbsent(IssueRef).nullable().optional(),
  before: orAbsent(IssueRef).nullable().optional(),
});
const move = operation(NEIGHBOURS);
/** An operation whose only references are or-absent, as a key limited to some teams could meet. */
const neighbours = operation(
  z.object({
    after: orAbsent(IssueRef).nullable().optional(),
    before: orAbsent(IssueRef).nullable().optional(),
  }),
);

/** Executor step 7 as `execute.ts` runs it: narrowed viewer, resolve, then the key backstop. */
async function step7(def: ReturnType<typeof operation>, input: unknown, who: Actor, db = fakeDb()) {
  const viewer = narrowToKeyTeams(who);
  const refs = await resolveRefs(def, input, viewer, db.db);
  const outside = refOutsideKeyTeams(viewer, refPlan(def), refs);
  return { refs, outside, queries: db.queries.length };
}

async function failure(promise: Promise<unknown>): Promise<SurfaceError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof SurfaceError))
    throw new Error(`Expected a SurfaceError, got ${String(error)}`);
  return error;
}

describe('an orAbsent reference that does not resolve (E6, AC-11, AC-14)', () => {
  // Each case is a neighbour the actor can't use, for a different reason. All must look alike.
  const cases: [string, Actor, string][] = [
    ['an unknown id', actor(), UNKNOWN],
    ['an unknown identifier', actor(), 'ZZZ-99'],
    ['an identifier past the integer column', actor(), 'ENG-99999999999'],
    ['a purged issue (no row)', actor(), '0192f0c1-0000-7000-8000-0000000000ee'],
    ['a private team the actor is not in, by id', actor(), PRV_ISSUE],
    ['a private team the actor is not in, by identifier', actor(), 'PRV-1'],
    ['an Admin who is not in the private team, by id', actor({ role: 'admin' }), PRV_ISSUE],
    ['an Admin who is not in the private team, by identifier', actor({ role: 'admin' }), 'prv-1'],
    ['an issue outside the key teamIds, by id', keyed([PRV]), ENG_ISSUE],
    ['an issue outside the key teamIds, by identifier', keyed([PRV]), 'ENG-1'],
    ['any issue for a key with teamIds: []', keyed([]), ENG_ISSUE],
    ['any identifier for a key with teamIds: []', keyed([]), 'ENG-1'],
  ];

  it.each(cases)('leaves out %s without an error', async (_name, who, value) => {
    const { refs, outside } = await step7(neighbours, { after: value }, who);
    expect(refs).toEqual({});
    expect(outside).toBeUndefined();
  });

  it('gives the same refs, the same backstop answer and the same query count in every case', async () => {
    // The identifier past the integer column is never queried (it can't match anything, whoever
    // asks), so it is the one case with fewer queries; it can't separate invisible from unknown.
    const comparable = cases.filter(([name]) => !name.includes('past the integer'));
    const results = [];
    for (const [, who, value] of comparable) {
      const { refs, outside, queries } = await step7(
        neighbours,
        { after: value, before: value },
        who,
      );
      results.push({ keys: Object.keys(refs), outside, queries });
    }
    for (const result of results) expect(result).toEqual(results[0]);
    expect(results[0]).toEqual({ keys: [], outside: undefined, queries: 2 });
  });

  it('runs the same number of queries for an unknown, an invisible and a visible neighbour', async () => {
    const count = async (value: string) =>
      (await step7(move, { issue: 'ENG-1', after: value }, actor())).queries;
    expect(await count(UNKNOWN)).toBe(await count(PRV_ISSUE));
    expect(await count(PRV_ISSUE)).toBe(await count(ENG_ISSUE));
    expect(await count('PRV-1')).toBe(await count('ENG-1'));
  });

  it('is absent when a lookup wrongly returns a row outside the key teams (the backstop case)', async () => {
    const who = keyed([PRV], { groups: ['workspace', 'user:u1', 'team:' + PRV] });
    const { refs, outside } = await step7(
      move,
      { issue: PRV_ISSUE, after: ENG_ISSUE },
      who,
      fakeDb({ leakyVisibility: true }),
    );
    expect(Object.keys(refs)).toEqual(['issue']);
    expect(outside).toBeUndefined();
  });

  it('still fails a required reference outside the key teams through the backstop', async () => {
    const who = keyed([PRV], { groups: ['workspace', 'user:u1', 'team:' + PRV] });
    const { refs, outside } = await step7(
      move,
      { issue: ENG_ISSUE },
      who,
      fakeDb({ leakyVisibility: true }),
    );
    // The lookup leaked the row, so only the backstop (`refOutsideKeyTeams`) refuses it: without
    // it `outside` is undefined and this fails.
    expect(refs['issue']).toMatchObject({ id: ENG_ISSUE, teamId: ENG });
    expect(outside?.location.key).toBe('issue');
  });
});

describe('an orAbsent reference that resolves', () => {
  it('is in refs, and null or missing values are left out as for any reference', async () => {
    const found = await step7(move, { issue: 'ENG-1', after: ENG_ISSUE, before: null }, actor());
    expect(Object.keys(found.refs).sort()).toEqual(['after', 'issue']);
    expect(found.refs['after']).toMatchObject({ id: ENG_ISSUE, teamKey: 'ENG' });
    const none = await step7(move, { issue: 'ENG-1' }, actor());
    expect(Object.keys(none.refs)).toEqual(['issue']);
  });

  it('resolves for a key whose teamIds include the issue team', async () => {
    const { refs } = await step7(move, { issue: 'ENG-1', after: 'ENG-1' }, keyed([ENG]));
    expect(Object.keys(refs).sort()).toEqual(['after', 'issue']);
  });
});

describe('only a lookup that finds nothing is absent', () => {
  it('still fails a required reference with the same NOT_FOUND as before', async () => {
    const error = await failure(step7(move, { issue: 'PRV-1' }, actor()));
    expect(error.code).toBe('NOT_FOUND');
    expect(error.message).toBe(
      'Issue "PRV-1" not found. Use an issue identifier like ENG-123, or an issue id.',
    );
    expect(error.details).toMatchObject({ issues: [{ path: ['issue'] }] });
  });

  it('fails a database error instead of treating it as absent', async () => {
    const boom = new Error('connection lost');
    const run = step7(move, { issue: 'ENG-1', after: ENG_ISSUE }, actor(), fakeDb({ fail: boom }));
    await expect(run).rejects.toBe(boom);
  });

  it('fails a SurfaceError that did not come from a missed lookup, NOT_FOUND included', async () => {
    for (const code of ['NOT_FOUND', 'INVALID_INPUT'] as const) {
      const error = new SurfaceError(code, 'something else');
      const db = fakeDb({ fail: error });
      // `issue` is required and fails first, so make the failing lookup the orAbsent one only.
      const onlyAbsent = operation(z.object({ after: orAbsent(IssueRef).optional() }));
      await expect(step7(onlyAbsent, { after: ENG_ISSUE }, actor(), db)).rejects.toBe(error);
    }
  });

  it('fails a required reference that is also named at an orAbsent place, in either order', async () => {
    const requiredLast = operation(z.object({ after: orAbsent(IssueRef), other: IssueRef }));
    const requiredFirst = operation(z.object({ other: IssueRef, after: orAbsent(IssueRef) }));
    for (const def of [requiredLast, requiredFirst]) {
      const error = await failure(step7(def, { after: 'PRV-1', other: 'PRV-1' }, actor()));
      expect(error.code).toBe('NOT_FOUND');
      expect(error.details).toMatchObject({ issues: [{ path: ['other'] }] });
    }
  });

  it('resolves the same visible issue at both places', async () => {
    const def = operation(z.object({ other: IssueRef, after: orAbsent(IssueRef) }));
    const { refs } = await step7(def, { other: 'ENG-1', after: 'ENG-1' }, actor());
    expect(refs['other']).toEqual(refs['after']);
  });
});

describe('the reference plan reads and checks the marker', () => {
  it('records mode orAbsent on the location, through nullable and optional', () => {
    const modes = refPlan(move).map((l: RefLocation) => [l.key, l.mode]);
    expect(modes).toEqual([
      ['issue', undefined],
      ['after', 'orAbsent'],
      ['before', 'orAbsent'],
    ]);
  });

  it('reads the marker in a nested object', () => {
    const def = operation(
      z.object({ position: z.object({ after: orAbsent(IssueRef) }).optional() }),
    );
    expect(refPlan(def).map((l) => [l.key, l.mode])).toEqual([['position.after', 'orAbsent']]);
  });

  it('adds nothing to a location without the marker', () => {
    for (const location of refPlan(operation(z.object({ issue: IssueRef })))) {
      expect(Object.keys(location)).not.toContain('mode');
    }
  });

  it('refuses a mode the resolver does not handle, so a new form cannot be declared unhandled', () => {
    const unknown = IssueRef.meta({ ...IssueRef.meta(), [SURFACE_REF_MODE_KEY]: 'lenient' });
    expect(() => refPlan(operation(z.object({ issue: unknown })))).toThrow(
      /unknown reference mode "lenient"/,
    );
    const nonsense = IssueRef.meta({ ...IssueRef.meta(), [SURFACE_REF_MODE_KEY]: true });
    expect(() => refPlan(operation(z.object({ issue: nonsense })))).toThrow(RefPlanError);
  });

  it('refuses orAbsent on a list, on a scoped reference and on a reference used as a scope', () => {
    expect(() => refPlan(operation(z.object({ issues: z.array(orAbsent(IssueRef)) })))).toThrow(
      /single reference, not a list/,
    );
    expect(() =>
      refPlan(operation(z.object({ team: TeamRef, status: orAbsent(StatusRef) }))),
    ).toThrow(/not supported on a scoped reference/);
    expect(() =>
      refPlan(operation(z.object({ team: orAbsent(TeamRef), status: StatusRef }))),
    ).toThrow(/which is orAbsent. A lenient reference can't be a scope/);
  });

  it('refuses the marker where it is not on a reference, and inside a union or array of objects', () => {
    const stray = z.string().meta({ [SURFACE_REF_MODE_KEY]: 'orAbsent' });
    expect(() => refPlan(operation(z.object({ note: stray })))).toThrow(
      /is not on a reference type/,
    );
    expect(() =>
      refPlan(operation(z.object({ either: z.union([orAbsent(IssueRef), z.number()]) }))),
    ).toThrow(/position the resolver does not support/);
    // Inside an array of objects the elements need their own scope issue (PLAN-022 S4).
    expect(() =>
      refPlan(operation(z.object({ items: z.array(z.object({ after: orAbsent(IssueRef) })) }))),
    ).toThrow(/need exactly one eachOrSkip issue/);
  });
});

describe('ambiguous names and the whole registry', () => {
  it('still fails an orAbsent reference whose name is ambiguous, with the lookup own error', async () => {
    const row = (id: string, displayName: string) => ({
      id,
      email: `${id}@example.test`,
      name: displayName,
      displayName,
      role: 'member',
      active: true,
      syncGroups: ['workspace'],
    });
    const db = {
      query: () => Promise.resolve({ rows: [row('u2', 'Sam'), row('u3', 'SAM')] }),
    };
    const def = operation(z.object({ owner: orAbsent(UserRef).optional() }));
    const error = await failure(resolveRefs(def, { owner: 'sam' }, actor(), db as never));
    expect(error.code).toBe('INVALID_INPUT');
    expect(error.message).toContain('2 users match "sam"');
  });

  // The plan is built when an operation first runs, so a wrong marker would fail only on a
  // request. Building every plan here finds it in the unit tests instead.
  it.each(ALL_OPERATIONS.map((op) => [op.name, op] as const))(
    'builds the reference plan of %s',
    (_name, op) => {
      expect(() => refPlan(op)).not.toThrow();
    },
  );
});

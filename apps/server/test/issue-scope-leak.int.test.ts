// PLAN-021 S3 leak test (SPEC-021 AC-33 leak part, AC-38, E46, E49; §5.3 item 14; permissions.md
// §5; CLAUDE.md rule 4; leak tests are not held). For private team SEC, a user outside it (a Member)
// and an API key limited to ENG (which can't see public team OPS either):
// - `scope` only narrows: `{or: [<any condition>, <SEC's id>]}`, negations (`neq`, `nin`) and the
//   limits' edges list, count and page exactly like the same scope with an unknown id instead,
//   with the same `totalCount`, cursors and nodes;
// - a SEC id in `filter` or `scope` matches nothing and the read answers, never `NOT_FOUND`; a SEC
//   team *name* in either is `NOT_FOUND`, identical to an unknown name, and a bad `filter` is
//   reported before a bad `scope`, as without SEC;
// - 8 levels and 200 nodes are accepted in `filter` and in `scope` at the same time (E49), 9 levels
//   and 201 nodes are `INVALID_INPUT` on the one that is over, the same with or without SEC's id;
// - `issue.groupBy {by: 'team'}` lists only visible teams, names none else, and counts what the
//   other groupings count;
// - a property over generated filters and scopes: the server's rows and count equal what the
//   client evaluator (`filterIssues` over the visible summaries) matches, with `{ full: true }`.
// A SEC member gets SEC's rows everywhere, so the answers come from visibility, not broken reads.
//
// Actors: a Member and an Admin outside SEC (no key), a key limited to ENG, a key limited to no team
// (`teamIds: []`, which must see nothing), and SEC's own member (the control). A deactivated
// creator's issue checks that a summary shows what `issue.get` already shows.
//
// NOT RUN (2026-11-30, the M2 test pause). The mutation check of PLAN-021 S3 "Done when" is also
// not done. The change to try: in `baseWhere` (`apps/server/src/executor/list.ts`) replace
// `and(visible, present, live, scoped, filtered, narrowed)` with
// `and(present, live, scoped, filtered, narrowed ?? visible)`. Only a request that SENDS `scope`
// changes (without one, `visible` still applies), so only these tests should fail, for each of
// the four actors: "only narrows…", "pages with the same cursors…", "treats negation like the
// control…", and only the SECOND check of "counts the same through issue.count and issue.list"
// (the first compares two reads that both send the same `scope`, so both would change alike);
// plus "an API key limited to no team … lists, counts and groups nothing" for its list and count
// parts only (its groupBy part would not fail: groupBy takes no `scope`), and the property.
// These should still pass (the deactivated creator's test too: ENG is visible to those actors
// anyway): the SEC id and name tests, the bad filter/scope order, the 8 level and 200 node tests, `issue.groupBy` (no `scope`) and the SEC member's control. Nobody
// has run this, so it is a prediction, not a result.
import { randomUUID } from 'node:crypto';
import { filterIssues, type Actor, type Filter } from '@surface/domain';
import { propertyParameters } from '@surface/config/properties';
import { issueFilterRowOfSummary, summaryCategories, type IssueSummary } from '@surface/operations';
import { drizzle } from 'drizzle-orm/node-postgres';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { seedTeamWorkflow, teamWorkflow } from '../src/handlers/teams/seed.js';
import { syncRepo, type Repo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;

const ana = randomUUID(); // a Member of ENG only
const zoe = randomUUID(); // an Admin, member of ENG only (the key's owner)
const sam = randomUUID(); // the only member of private SEC
const leo = randomUUID(); // a member of ENG who made an issue and was then deactivated
const ops = randomUUID(); // a second public team, OPS
let anaActor: Actor;
let samActor: Actor;
/** Zoe, a signed-in Admin who isn't in SEC, with no API key. */
let zoeActor: Actor;
/** Zoe through an API key limited to ENG. */
let engKeyActor: Actor;
/** Zoe through an API key limited to no team at all (`teamIds: []`). */
let noTeamKeyActor: Actor;

const NOW = new Date('2026-11-30T12:00:00.000Z');

async function transaction(write: (repo: Repo) => Promise<unknown>): Promise<void> {
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    await write(repo);
    await repo.flush({});
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function ok(operation: string, input: object, actor: Actor): Promise<unknown> {
  const result = await executor.execute(operation, input, actor);
  if (!result.ok) throw new Error(`${operation}: ${result.error.message}`);
  return result.result;
}

/** The error with the ids and names that differ between two runs masked, or `{ ok: true }`. */
async function failure(operation: string, input: object, actor: Actor, hidden: string[]) {
  const result = await executor.execute(operation, input, actor);
  if (result.ok) return { ok: true };
  const hide = (text: string) => hidden.reduce((t, word) => t.replaceAll(word, '<ref>'), text);
  const { code, message, issues } = result.error;
  return {
    code,
    message: hide(message),
    issues: (issues ?? []).map((issue) => ({ ...issue, message: hide(issue.message) })),
  };
}

interface Page {
  nodes: IssueSummary[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  totalCount?: number;
}
const list = async (input: object, actor: Actor) =>
  (await ok('issue.list', { withTotal: true, ...input }, actor)) as Page;
const count = async (input: object, actor: Actor) =>
  ((await ok('issue.count', input, actor)) as { count: number }).count;

/** `levels` nested groups around one leaf (a group at depth 8 is the first one too deep). */
function nested(levels: number, leaf: Filter): Filter {
  let node = leaf;
  for (let i = 0; i < levels; i++) node = i % 2 === 0 ? { and: [node] } : { or: [node] };
  return node;
}
const manyLeaves = (n: number, leaf: Filter): Filter => ({
  and: Array.from({ length: n }, () => leaf),
});

const team = (value: string | string[], op: 'eq' | 'neq' | 'in' | 'nin' = 'eq'): Filter => ({
  field: 'team',
  op,
  value,
});
const anyIssue: Filter = { field: 'priority', op: 'gte', value: 0 };

const secIssues = [uuidv7(), uuidv7(), uuidv7()];
const engIssues = [uuidv7(), uuidv7(), uuidv7()];
const opsIssues = [uuidv7(), uuidv7()];
const leoIssue = uuidv7();
const ids = (page: Page) => page.nodes.map((n) => n.id);

beforeAll(async () => {
  h = await executorHarness();
  await transaction(async (repo) => {
    for (const [id, name] of [
      [ana, 'ana'],
      [zoe, 'zoe'],
      [sam, 'sam'],
      [leo, 'leo'],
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
      [h.teams.eng, leo],
    ] as const) {
      await repo.insert('TeamMembership', { id: randomUUID(), teamId, userId, syncGroups: [] });
    }
    const workflow = teamWorkflow(ops);
    await repo.insert('Team', {
      id: ops,
      key: 'OPS',
      name: 'Operations',
      private: false,
      defaultStatusId: workflow.defaultStatusId,
      syncGroups: [],
    });
    await seedTeamWorkflow(repo, workflow);
  });
  const publicTeams = [h.teams.eng, ops];
  anaActor = actorFor({
    id: ana,
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  samActor = actorFor({
    id: sam,
    memberships: [{ teamId: h.teams.sec, private: true }],
    publicTeams,
  });
  zoeActor = actorFor({
    id: zoe,
    role: 'admin',
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  noTeamKeyActor = actorFor(
    { id: zoe, role: 'admin', memberships: [{ teamId: h.teams.eng, private: false }], publicTeams },
    {
      kind: 'api',
      apiKey: { id: 'key-0', permissions: null, teamIds: [], allowDestructive: false },
    },
  );
  engKeyActor = actorFor(
    { id: zoe, role: 'admin', memberships: [{ teamId: h.teams.eng, private: false }], publicTeams },
    {
      kind: 'api',
      apiKey: { id: 'key-1', permissions: null, teamIds: [h.teams.eng], allowDestructive: false },
    },
  );
  executor = testExecutor(h.pool).executor;
  const create = async (id: string, teamKey: string, title: string, priority: number, a: Actor) =>
    ok('issue.create', { id, team: teamKey, title, priority }, a);
  for (const [i, id] of secIssues.entries()) await create(id, 'SEC', `Secret ${i}`, i, samActor);
  for (const [i, id] of engIssues.entries())
    await create(id, 'ENG', `Engine ${i}`, i + 1, anaActor);
  for (const [i, id] of opsIssues.entries()) await create(id, 'OPS', `Ops ${i}`, i + 2, anaActor);
  // An ENG issue by someone who has since been deactivated (their row and name stay).
  const leoActor = actorFor({
    id: leo,
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  await create(leoIssue, 'ENG', 'Left behind', 1, leoActor);
  await transaction((repo) => repo.update('User', leo, { active: false }));
});
afterAll(async () => {
  await h.close();
});

const SEC_NAME = 'Security';

const engAll = () => [...engIssues, leoIssue];
for (const [who, actor, visible] of [
  ['a Member outside SEC', () => anaActor, () => [...engAll(), ...opsIssues]],
  ['an Admin outside SEC, no API key', () => zoeActor, () => [...engAll(), ...opsIssues]],
  ['an API key limited to ENG', () => engKeyActor, () => engAll()],
  ['an API key limited to no team', () => noTeamKeyActor, () => []],
] as const) {
  describe(`scope for ${who}`, () => {
    it('only narrows: an or with SEC’s id lists, counts and pages like the same or with an unknown id', async () => {
      const withSec = (leaf: Filter): Filter => ({ or: [leaf, team(h.teams.sec)] });
      const withNone = (leaf: Filter): Filter => ({ or: [leaf, team(randomUUID())] });
      for (const leaf of [
        anyIssue,
        { field: 'priority', op: 'lte', value: 2 } satisfies Filter,
        { field: 'title', op: 'contains', value: 'e' } satisfies Filter,
      ]) {
        const real = await list({ scope: withSec(leaf), limit: 100 }, actor());
        const none = await list({ scope: withNone(leaf), limit: 100 }, actor());
        expect(real).toEqual(none);
        for (const id of ids(real)) expect(visible()).toContain(id);
        for (const id of secIssues) expect(ids(real)).not.toContain(id);
        expect(real.totalCount).toBe(await count({ scope: withSec(leaf) }, actor()));
      }
      // Whole-list control: `scope` of everything lists all the actor sees, SEC's never.
      const all = await list({ scope: withSec(anyIssue), limit: 100 }, actor());
      expect(ids(all).sort()).toEqual([...visible()].sort());
      expect(all.totalCount).toBe(visible().length);
    });

    it('pages with the same cursors and totalCount whether or not SEC is named', async () => {
      const run = async (scope: Filter) => {
        const pages: Page[] = [];
        let cursor: string | undefined;
        do {
          const page = await list({ scope, limit: 1, ...(cursor ? { cursor } : {}) }, actor());
          pages.push(page);
          cursor = page.pageInfo.endCursor ?? undefined;
          if (!page.pageInfo.hasNextPage) break;
        } while (pages.length < 20);
        return pages;
      };
      const real = await run({ or: [anyIssue, team(h.teams.sec)] });
      const none = await run({ or: [anyIssue, team(randomUUID())] });
      expect(real).toEqual(none);
      // A list with nothing to show is still one (empty) page.
      expect(real).toHaveLength(Math.max(1, visible().length));
    });

    it('treats negation like the control: neq and nin of SEC change nothing, eq of SEC matches nothing', async () => {
      const control = await list({ limit: 100 }, actor());
      for (const scope of [
        team(h.teams.sec, 'neq'),
        team([h.teams.sec], 'nin'),
        { and: [team(h.teams.sec, 'neq'), anyIssue] } satisfies Filter,
        { or: [team(h.teams.sec), team(h.teams.sec, 'neq')] } satisfies Filter,
      ]) {
        expect(await list({ scope, limit: 100 }, actor())).toEqual(control);
      }
      for (const scope of [team(h.teams.sec), team([h.teams.sec, randomUUID()], 'in')]) {
        const page = await list({ scope, limit: 100 }, actor());
        expect(page.nodes).toEqual([]);
        expect(page.totalCount).toBe(0);
        expect(await count({ scope }, actor())).toBe(0);
      }
    });

    it('answers a SEC id in filter or scope like an unknown id, never NOT_FOUND', async () => {
      for (const input of [{ filter: team(h.teams.sec) }, { scope: team(h.teams.sec) }]) {
        expect(await executor.execute('issue.list', input, actor())).toMatchObject({ ok: true });
        expect(await executor.execute('issue.count', input, actor())).toMatchObject({ ok: true });
      }
    });

    it('answers a SEC team name in scope or filter exactly like an unknown name', async () => {
      for (const [secRef, unknown] of [
        ['SEC', 'ZZZ'],
        [SEC_NAME, 'Nothing'],
      ] as const) {
        for (const key of ['filter', 'scope'] as const) {
          for (const operation of ['issue.list', 'issue.count'] as const) {
            const real = await failure(operation, { [key]: team(secRef) }, actor(), [secRef]);
            const none = await failure(operation, { [key]: team(unknown) }, actor(), [unknown]);
            expect(real, `${operation} ${key} ${secRef}`).toMatchObject({ code: 'NOT_FOUND' });
            expect(real).toEqual(none);
          }
        }
      }
    });

    it('reports a bad filter before a bad scope, with or without SEC', async () => {
      const bad: Filter = { field: 'nope', op: 'eq', value: 1 };
      for (const scope of [team('SEC'), team('ZZZ'), bad]) {
        const real = await failure('issue.list', { filter: bad, scope }, actor(), []);
        expect(real).toMatchObject({ code: 'INVALID_INPUT' });
        expect(JSON.stringify(real)).toContain('filter');
        expect(JSON.stringify(real)).not.toContain('scope');
      }
      // A good filter and a bad scope: the path starts at scope.
      const real = await failure('issue.list', { scope: bad }, actor(), []);
      expect(real).toMatchObject({ code: 'INVALID_INPUT' });
      expect(JSON.stringify(real)).toContain('scope');
    });

    it('validates scope and filter separately at 8 levels and 200 nodes (E49), the same with SEC’s id', async () => {
      for (const leaf of [anyIssue, team(h.teams.sec), team(randomUUID())]) {
        for (const [name, filter] of [
          ['8 levels', nested(8, leaf)],
          ['200 nodes', manyLeaves(199, leaf)],
        ] as const) {
          const asFilter = await executor.execute('issue.list', { filter }, actor());
          const asScope = await executor.execute('issue.list', { scope: filter }, actor());
          const both = await executor.execute('issue.list', { filter, scope: filter }, actor());
          expect(asFilter.ok, `${name} filter`).toBe(true);
          expect(asScope.ok, `${name} scope`).toBe(true);
          expect(both.ok, `${name} both`).toBe(true);
        }
        for (const [name, tooBig, message] of [
          ['9 levels', nested(9, leaf), 'nested too deeply'],
          ['201 nodes', manyLeaves(200, leaf), 'too large'],
        ] as const) {
          for (const key of ['filter', 'scope'] as const) {
            const result = await executor.execute('issue.list', { [key]: tooBig }, actor());
            expect(result.ok, `${name} ${key}`).toBe(false);
            if (!result.ok) {
              expect(result.error.code).toBe('INVALID_INPUT');
              expect(JSON.stringify(result.error)).toContain(message);
              expect(JSON.stringify(result.error)).not.toContain(h.teams.sec);
            }
          }
          // The other one stays valid: each is checked on its own.
          const other = await executor.execute(
            'issue.list',
            { filter: nested(8, anyIssue), scope: tooBig },
            actor(),
          );
          expect(other.ok).toBe(false);
        }
      }
    });

    it('counts the same through issue.count and issue.list', async () => {
      const scope: Filter = { or: [{ field: 'priority', op: 'gte', value: 2 }, team(h.teams.sec)] };
      const page = await list({ scope, limit: 100 }, actor());
      expect(await count({ scope }, actor())).toBe(page.nodes.length);
      expect(await count({ scope, filter: team(h.teams.sec, 'neq') }, actor())).toBe(
        page.nodes.length,
      );
    });
  });
}

describe('issue.groupBy {by: "team"}', () => {
  const groups = async (actor: Actor, extra: object = {}) =>
    (
      (await ok('issue.groupBy', { by: 'team', ...extra }, actor)) as {
        groups: { key: string | null; name: string; count: number }[];
      }
    ).groups;

  it('lists only the teams the actor sees, with their names and counts', async () => {
    const seen = await groups(anaActor);
    expect(seen.map((g) => g.key).sort()).toEqual([h.teams.eng, ops].sort());
    expect(seen.find((g) => g.key === h.teams.eng)).toMatchObject({
      name: 'Engineering',
      count: 4,
    });
    expect(seen.find((g) => g.key === ops)).toMatchObject({ name: 'Operations', count: 2 });
    const text = JSON.stringify(seen);
    expect(text).not.toContain(h.teams.sec);
    expect(text).not.toContain(SEC_NAME);
    expect(text).not.toContain(sam);
  });

  it('lists only ENG for a key limited to ENG, never OPS or SEC', async () => {
    const seen = await groups(engKeyActor);
    expect(seen).toEqual([{ key: h.teams.eng, name: 'Engineering', count: 4 }]);
  });

  it('adds up to what the other groupings and the count see', async () => {
    for (const actor of [anaActor, zoeActor, engKeyActor, noTeamKeyActor]) {
      const total = await count({}, actor);
      const byTeam = (await groups(actor)).reduce((n, g) => n + g.count, 0);
      expect(byTeam).toBe(total);
      const byPriority = (await ok('issue.groupBy', { by: 'priority' }, actor)) as {
        groups: { count: number }[];
      };
      expect(byPriority.groups.reduce((n, g) => n + g.count, 0)).toBe(total);
    }
  });

  it('applies a filter naming SEC like an unknown team: no groups, no error', async () => {
    expect(await groups(anaActor, { filter: team(h.teams.sec) })).toEqual([]);
    expect(await groups(anaActor, { filter: team(h.teams.sec, 'neq') })).toEqual(
      await groups(anaActor),
    );
  });

  it('is the control: SEC’s own member sees SEC with its name and count', async () => {
    const seen = await groups(samActor);
    expect(seen.find((g) => g.key === h.teams.sec)).toMatchObject({ name: SEC_NAME, count: 3 });
  });
});

describe('an API key limited to no team (teamIds: [])', () => {
  // Ids, not names: a name outside the key's teams is `NOT_FOUND`, which is not what is tested here.
  const scopesOf = (): Filter[] => [
    team(h.teams.eng),
    team([h.teams.eng, ops], 'in'),
    { or: [anyIssue, team(h.teams.eng)] },
    team(h.teams.eng, 'neq'),
    anyIssue,
  ];

  it('lists, counts and groups nothing, even when scope or filter names ENG', async () => {
    const scopes = scopesOf();
    for (const scope of [...scopes, undefined]) {
      const input = scope === undefined ? {} : { scope };
      const page = await list({ ...input, limit: 100 }, noTeamKeyActor);
      expect(page.nodes).toEqual([]);
      expect(page.totalCount).toBe(0);
      expect(await count(input, noTeamKeyActor)).toBe(0);
      const grouped = (await ok('issue.groupBy', { by: 'team', ...input }, noTeamKeyActor)) as {
        groups: unknown[];
      };
      // `groupBy` takes no `scope` (it is dropped), and still sees nothing.
      expect(grouped.groups).toEqual([]);
    }
    for (const filter of scopes) {
      expect((await list({ filter, limit: 100 }, noTeamKeyActor)).nodes).toEqual([]);
      expect(await count({ filter }, noTeamKeyActor)).toBe(0);
    }
  });
});

describe('a deactivated creator', () => {
  it('shows in a summary exactly what issue.get already shows of them, and nothing more', async () => {
    const got = (await ok('issue.get', { issue: leoIssue }, anaActor)) as Record<string, unknown>;
    expect(got['creator']).toEqual({ id: leo, name: 'leo' });
    for (const actor of [anaActor, zoeActor, engKeyActor]) {
      const page = await list({ scope: team(h.teams.eng), limit: 100 }, actor);
      const node = page.nodes.find((n) => n.id === leoIssue);
      expect(node, 'the deactivated creator’s issue is listed').toBeDefined();
      expect(node?.creator).toEqual(got['creator']);
      // Every field of the summary reads the same as in `issue.get`: nothing the get hides.
      for (const [key, value] of Object.entries(node ?? {})) expect(got[key], key).toEqual(value);
      // No email, role or active flag of the creator travels in the summary.
      expect(JSON.stringify(node)).not.toMatch(/leo@example|"active"|"role"/);
    }
    // A filter on the deactivated creator still works, as on the replica.
    const byCreator = await list(
      { filter: { field: 'creator', op: 'eq', value: leo }, limit: 100 },
      anaActor,
    );
    expect(ids(byCreator)).toEqual([leoIssue]);
  });
});

describe('scope for SEC’s own member (the control)', () => {
  it('lists SEC’s rows through the same scope, so the answers above come from visibility', async () => {
    const page = await list({ scope: team(h.teams.sec), limit: 100 }, samActor);
    expect(ids(page).sort()).toEqual([...secIssues].sort());
    expect(page.totalCount).toBe(3);
  });
});

describe('scope and filter against the client evaluator (property)', () => {
  const teamIds = () => [h.teams.eng, h.teams.sec, ops, randomUUID()];
  const leaf = fc.oneof(
    fc
      .tuple(
        fc.constantFrom('eq', 'neq', 'in', 'nin'),
        fc.array(fc.nat({ max: 3 }), { minLength: 1, maxLength: 3 }),
      )
      .map(([op, picks]): Filter => {
        const all = teamIds();
        const values = picks.map((i) => all[i] ?? h.teams.sec);
        return op === 'eq' || op === 'neq'
          ? { field: 'team', op, value: values[0] ?? h.teams.sec }
          : { field: 'team', op, value: values };
      }),
    fc.nat({ max: 4 }).map((value): Filter => ({ field: 'priority', op: 'lte', value })),
    fc
      .constantFrom('e', 'S', 'zzz')
      .map((value): Filter => ({ field: 'title', op: 'contains', value })),
    fc.boolean().map((value): Filter => ({ field: 'assignee', op: 'exists', value })),
  );
  const tree: fc.Arbitrary<Filter> = fc.letrec<{ node: Filter }>((tie) => ({
    node: fc.oneof(
      { depthSize: 'small', maxDepth: 3 },
      leaf,
      fc.array(tie('node'), { maxLength: 3 }).map((and): Filter => ({ and })),
      fc.array(tie('node'), { maxLength: 3 }).map((or): Filter => ({ or })),
    ),
  })).node;

  it('returns the rows and count the client matches over the visible rows, and never SEC’s', async () => {
    const actors = [anaActor, zoeActor, engKeyActor, noTeamKeyActor];
    const seen = new Map<Actor, Page>();
    for (const a of actors) seen.set(a, await list({ limit: 100 }, a));
    await fc.assert(
      fc.asyncProperty(
        fc.option(tree, { nil: undefined }),
        fc.option(tree, { nil: undefined }),
        fc.constantFrom(...actors),
        async (filter, scope, actor) => {
          const visible = seen.get(actor)?.nodes ?? [];
          const rows = visible.map((s) => ({ summary: s, ...issueFilterRowOfSummary(s) }));
          const categoryOf = summaryCategories(visible);
          const ctx = { now: NOW.getTime(), timeZone: 'UTC', me: null };
          let expected = rows;
          for (const part of [filter, scope]) {
            if (part !== undefined) expected = filterIssues(expected, part, ctx, categoryOf);
          }
          const page = await list(
            { limit: 100, ...(filter ? { filter } : {}), ...(scope ? { scope } : {}) },
            actor,
          );
          expect(ids(page).sort()).toEqual(expected.map((r) => r.summary.id).sort());
          expect(page.totalCount).toBe(expected.length);
          for (const id of secIssues) expect(ids(page)).not.toContain(id);
        },
      ),
      propertyParameters({ numRuns: 120, seed: 21_003 }, { full: true }),
    );
  });
});

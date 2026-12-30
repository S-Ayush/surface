// PLAN-023 S7 and S8 leak test (SPEC-023 AC-14 to AC-16, AC-25, §5.3; permissions.md §5; CLAUDE.md
// rule 4; not held, plans README §6). Private team SEC and users outside it (a Member, an Admin, an
// API key limited to ENG): `issue.search` never returns a SEC issue, comment or snippet, never
// counts one, and answers for SEC's identifiers and team key exactly like for things that don't
// exist. The SEC member finds them, so the answers come from visibility, not a broken query.
import { randomUUID } from 'node:crypto';
import type { Actor } from '@surface/domain';
import { propertyParameters } from '@surface/config/properties';
import { drizzle } from 'drizzle-orm/node-postgres';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
let logs: ReturnType<typeof testExecutor>['logs'];
let ana: Actor;
let zoe: Actor;
let sam: Actor;
let engKey: Actor;
const ids = { ana: randomUUID(), zoe: randomUUID(), sam: randomUUID() };

interface Hit {
  issue: { identifier: string };
  matchedIn: string;
  snippet: { text: string } | null;
}
interface Answer {
  nodes: Hit[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  totalCount?: number;
}

async function run(operation: string, input: object, actor: Actor) {
  return executor.execute(operation, input, actor);
}
async function ok<T = unknown>(operation: string, input: object, actor: Actor): Promise<T> {
  const result = await run(operation, input, actor);
  if (!result.ok) throw new Error(`${operation}: ${result.error.message}`);
  return result.result as T;
}
const search = (query: string, actor: Actor, extra: object = {}) =>
  ok<Answer>('issue.search', { query, withTotal: true, includeArchived: true, ...extra }, actor);

/** What an outsider is told, without the one thing that may differ between two calls. */
async function answer(input: object, actor: Actor): Promise<unknown> {
  const result = await run('issue.search', input, actor);
  return result.ok ? result.result : { code: result.error.code, message: result.error.message };
}

beforeAll(async () => {
  h = await executorHarness();
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    for (const [name, id] of Object.entries(ids)) {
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
      [h.teams.eng, ids.ana],
      [h.teams.eng, ids.zoe],
      [h.teams.sec, ids.sam],
    ] as const) {
      await repo.insert('TeamMembership', { id: randomUUID(), teamId, userId, syncGroups: [] });
    }
    await repo.flush({});
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  const publicTeams = [h.teams.eng];
  const eng = [{ teamId: h.teams.eng, private: false }];
  ana = actorFor({ id: ids.ana, memberships: eng, publicTeams });
  zoe = actorFor({ id: ids.zoe, role: 'admin', memberships: eng, publicTeams });
  sam = actorFor({
    id: ids.sam,
    memberships: [{ teamId: h.teams.sec, private: true }],
    publicTeams,
  });
  engKey = actorFor(
    { id: ids.sam, memberships: [{ teamId: h.teams.sec, private: true }], publicTeams },
    {
      kind: 'api',
      apiKey: { id: 'key-1', permissions: null, teamIds: [h.teams.eng], allowDestructive: false },
    },
  );
  ({ executor, logs } = testExecutor(h.pool));

  await ok('issue.create', { team: 'ENG', title: 'Fix login', description: 'public words' }, ana);
  await ok(
    'issue.create',
    { id: uuidv7(), team: 'SEC', title: 'Rotate walrus token', description: 'narwhal plan' },
    sam,
  );
  await ok('comment.create', { issue: 'SEC-1', body: 'pangolin details' }, sam);
});
afterAll(async () => {
  await h.close();
});

describe('issue.search never shows a private team to an outsider', () => {
  const words = ['walrus', 'narwhal', 'pangolin', 'SEC-1', 'sec1', 'walr', '"walrus token"'];

  it.each(words)('finds %s for the SEC member', async (query) => {
    const found = await search(query, sam);
    expect(found.nodes.map((n) => n.issue.identifier)).toEqual(['SEC-1']);
    expect(found.totalCount).toBe(1);
  });

  it.each(words)('answers %s like a query that matches nothing', async (query) => {
    const nothing = await answer({ query: 'zzzunknown', withTotal: true }, ana);
    for (const actor of [ana, zoe, engKey]) {
      expect(await answer({ query, withTotal: true, includeArchived: false }, actor)).toEqual(
        nothing,
      );
    }
  });

  it.each(['SEC-1 login', 'login SEC-1', 'SEC-1 SEC-99', 'SEC-1 sec-1', '"SEC-1"'])(
    'treats a private identifier in %s like an unknown one',
    async (query) => {
      const unknown = query.replace(/SEC-1\b/gi, 'SEC-98').replace(/sec-1\b/g, 'sec-98');
      expect(await answer({ query, withTotal: true }, ana)).toEqual(
        await answer({ query: unknown, withTotal: true }, ana),
      );
    },
  );

  it('answers a private or out-of-key team like an unknown team', async () => {
    const unknown = await answer({ query: 'login', team: 'NOPE' }, ana);
    const secret = await answer({ query: 'login', team: 'SEC' }, ana);
    expect(secret).toEqual({ ...(unknown as object), message: expect.any(String) as string });
    expect((secret as { code: string }).code).toBe('NOT_FOUND');
    expect((await answer({ query: 'login', team: 'SEC' }, engKey)) as object).toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('logs the length and count of a search, never its text', async () => {
    await search('pangolin', sam);
    const text = logs.text();
    expect(text).toContain('"queryLength":8');
    expect(text).not.toContain('pangolin');
  });

  it('gives the same results with and without a private issue that matches', async () => {
    const word = fc.constantFrom('login', 'public', 'words', 'walrus', 'SEC-1', 'fix');
    await fc.assert(
      fc.asyncProperty(fc.array(word, { minLength: 1, maxLength: 3 }), async (terms) => {
        const query = terms.join(' ');
        const before = await search(query, ana);
        const created = await ok<{ identifier: string }>(
          'issue.create',
          { team: 'SEC', title: `${query} fix login`, description: `${query} public words` },
          sam,
        );
        await ok('comment.create', { issue: created.identifier, body: `${query} fix` }, sam);
        const after = await search(query, ana);
        expect(after).toEqual(before);
      }),
      propertyParameters({ seed: 20261230, numRuns: 40 }, { full: true }),
    );
  });
});

// WRITTEN, NOT RUN. Archived and deleted private rows, later pages and private filter values.
describe('issue.search: private rows in the archive, the trash, later pages and filters', () => {
  let statusId = '';
  let labelId = '';

  beforeAll(async () => {
    await ok('issue.create', { team: 'ENG', title: 'ibex one' }, ana);
    await ok('issue.create', { team: 'ENG', title: 'ibex two' }, ana);
    // The label and the default status are on "ibex live": without the visibility check, both
    // filters below would find it.
    await ok('label.create', { team: 'SEC', name: 'Heron' }, sam);
    for (const title of ['ibex archived', 'ibex deleted']) {
      await ok('issue.create', { team: 'SEC', title }, sam);
    }
    await ok('issue.create', { team: 'SEC', title: 'ibex live', labels: ['Heron'] }, sam);
    await h.pool.query(`UPDATE issues SET archived_at = now() WHERE title = 'ibex archived'`);
    const { rows: trash } = await h.pool.query<{ id: string }>(
      `SELECT id FROM issues WHERE title = 'ibex deleted'`,
    );
    await ok('issue.delete', { issue: trash[0]?.id }, sam);
    const { rows: labels } = await h.pool.query<{ id: string }>(
      `SELECT id FROM labels WHERE name = 'Heron'`,
    );
    labelId = labels[0]?.id ?? '';
    const { rows: statuses } = await h.pool.query<{ id: string }>(
      'SELECT default_status_id AS id FROM teams WHERE id = $1',
      [h.teams.sec],
    );
    statusId = statuses[0]?.id ?? '';
  });

  it('pages through the visible rows only, archived included', async () => {
    for (const actor of [ana, zoe, engKey]) {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page: Answer = await search('ibex', actor, {
          limit: 1,
          ...(cursor === null ? {} : { cursor }),
        });
        expect(page.totalCount).toBe(2);
        seen.push(...page.nodes.map((n) => n.issue.identifier));
        cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
      } while (cursor !== null);
      expect(seen).toHaveLength(2);
      expect(seen.every((identifier) => identifier.startsWith('ENG-'))).toBe(true);
    }
  });

  it('answers a filter naming a private status or label like one naming an unknown id', async () => {
    for (const [field, op, hidden] of [
      ['status', 'in', statusId],
      ['labels', 'in', labelId],
    ] as const) {
      const unknown = uuidv7();
      for (const actor of [ana, zoe, engKey]) {
        const about = async (id: string) =>
          JSON.stringify(
            await answer({ query: 'ibex', filter: { field, op, value: [id] } }, actor),
          ).replaceAll(id, '<id>');
        expect(await about(hidden), field).toBe(await about(unknown));
      }
    }
  });

  it('shows nothing of the private team when filtering by its member', async () => {
    const found = await search('ibex', ana, {
      filter: { field: 'creator', op: 'in', value: [ids.sam] },
    });
    expect(found.nodes).toEqual([]);
    expect(found.totalCount).toBe(0);
  });
});

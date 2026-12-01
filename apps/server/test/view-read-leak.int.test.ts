// PLAN-021 S4 leak test (SPEC-021 §5.2, E19; permissions.md §5 leak checklist, "Views"): `view.get`
// and `view.list` through the real executor and Postgres.
// - a view the actor can't see (a private team's, another user's personal view, an Admin's view of
//   someone else's personal view) is answered exactly like one that doesn't exist: the whole
//   answer, error code, message, path, details and suggestions, matches except `correlationId`;
// - lists hold visible views only, and so do their pages, cursors, order and `hasNextPage` (the
//   list has no `totalCount`: SPEC-021 §6 has no `withTotal`);
// - two views of one name are ambiguous only when the actor sees both, and a name that one visible
//   and one hidden view share finds the visible one;
// - a view whose stored filter can't be read is returned with `{or: []}` (matches no issues);
// - a key limited to some teams reads workspace views and its teams' views, never a personal view,
//   its owner's included, by id, by name or in a list; `teamIds: []` means no team, `null` means
//   every team.
//
// Real changes that show someone a view they shouldn't see and make this file fail (NOBODY HAS RUN
// THIS TEST or shown it fails with them). One layer is not enough to expose a view, because three
// layers protect it, so each change names the lines that go together:
// 1. A private team's view for a non-member: remove the `sync_groups &&` condition from
//    `VIEW_VISIBLE_SQL` (refs/sources.ts) AND the `arrayOverlaps(customViews.syncGroups, ...)` in
//    `viewVisibleSql` (handlers/views/access.ts). `view.get` of the SEC view by ana then succeeds.
// 2. Another user's personal view: make `customViewGroups` give a personal view `['workspace']`
//    (view-models.ts) AND remove the owner clause (`v.scope <> 'personal' OR v.owner_id = $4`) from
//    `VIEW_VISIBLE_SQL` AND `own` from `viewConditions`. Admin `root` and `sam` then read it.
//    The group change alone is NOT caught here (the owner clause still hides the row); it is
//    caught by view-groups.int.test.ts, view-models.test.ts and the sync suite.
// 3. A limited key's personal view: make `viewConditions` return `own` for every key (drop the
//    `keyTeams` branch) AND drop the `$3` condition from `VIEW_VISIBLE_SQL`. Dropping only the
//    `ne(customViews.scope, 'personal')` in that branch changes nothing, because the team
//    condition after it already leaves personal views out.
import { randomUUID } from 'node:crypto';
import { DEFAULT_VIEW_STATE, type Actor } from '@surface/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let run: (name: string, input: unknown, actor: Actor) => Promise<Record<string, unknown>>;

const ana = randomUUID(); // ENG member, owns the personal view
const sam = randomUUID(); // SEC member
const root = randomUUID(); // Admin, member of nothing
const ids = {
  workspace: randomUUID(),
  eng: randomUUID(),
  sec: randomUUID(),
  personal: randomUUID(),
  dupWorkspace: randomUUID(),
  dupSec: randomUUID(),
  dupPersonal: randomUUID(),
  damaged: randomUUID(),
};
const NAMES = {
  workspace: 'Everyone',
  eng: 'ENG board',
  sec: 'Secret board',
  personal: 'Mine',
  dup: 'Twin',
};

const view = (
  id: string,
  name: string,
  extra: { scope: 'workspace' | 'team' | 'personal'; teamId: string | null },
) => ({
  id,
  name,
  model: 'issue' as const,
  description: '',
  icon: null,
  color: null,
  ownerId: ana,
  creatorId: ana,
  filters: { and: [] },
  display: DEFAULT_VIEW_STATE,
  syncGroups: [],
  ...extra,
});

const actors: Record<string, Actor> = {};
/** An API key of `who`, with that user's real memberships, limited to `teamIds`. */
const keyFor = (who: 'ana' | 'sam' | 'root', teamIds: readonly string[] | null) => {
  const memberships = {
    ana: [{ teamId: h.teams.eng, private: false }],
    sam: [{ teamId: h.teams.sec, private: true }],
    root: [],
  }[who];
  return actorFor(
    {
      id: { ana, sam, root }[who],
      role: who === 'root' ? 'admin' : 'member',
      memberships,
      publicTeams: [h.teams.eng],
    },
    { kind: 'api', apiKey: { id: 'k', permissions: null, teamIds, allowDestructive: false } },
  );
};

beforeAll(async () => {
  h = await executorHarness();
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    for (const [id, name] of [
      [ana, 'ana'],
      [sam, 'sam'],
      [root, 'root'],
    ] as const) {
      await repo.insert('User', { id, email: `${name}@example.com`, name, displayName: name });
    }
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.eng, userId: ana });
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.sec, userId: sam });
    const put = (id: string, name: string, extra: Parameters<typeof view>[2]) =>
      repo.insert('CustomView', view(id, name, extra));
    await put(ids.workspace, NAMES.workspace, { scope: 'workspace', teamId: null });
    await put(ids.eng, NAMES.eng, { scope: 'team', teamId: h.teams.eng });
    await put(ids.sec, NAMES.sec, { scope: 'team', teamId: h.teams.sec });
    await put(ids.personal, NAMES.personal, { scope: 'personal', teamId: null });
    await put(ids.dupWorkspace, NAMES.dup, { scope: 'workspace', teamId: null });
    await put(ids.dupSec, NAMES.dup, { scope: 'team', teamId: h.teams.sec });
    await put(ids.dupPersonal, NAMES.dup, { scope: 'personal', teamId: null });
    // A workspace view whose stored filter can't be read (damaged data; writes validate filters).
    await repo.insert('CustomView', {
      ...view(ids.damaged, 'Damaged', { scope: 'workspace', teamId: null }),
      filters: { bogus: 1 },
    });
    await repo.flush({});
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  const eng = { teamId: h.teams.eng, private: false };
  const publicTeams = [h.teams.eng];
  actors['ana'] = actorFor({ id: ana, memberships: [eng], publicTeams });
  actors['sam'] = actorFor({
    id: sam,
    memberships: [{ teamId: h.teams.sec, private: true }],
    publicTeams,
  });
  actors['root'] = actorFor({ id: root, role: 'admin', publicTeams });
  const { executor } = testExecutor(h.pool);
  run = async (name, input, actor) => {
    const result = await executor.execute(name, input, actor);
    return JSON.parse(JSON.stringify(result)) as Record<string, unknown>;
  };
});
afterAll(async () => {
  await h.close();
});

const actor = (name: string): Actor => {
  const found = actors[name];
  if (found === undefined) throw new Error(`no actor ${name}`);
  return found;
};

/** The whole answer without `correlationId`, with the asked-for value masked. */
function shape(answer: Record<string, unknown>, asked: string): unknown {
  const text = JSON.stringify(answer, (k, v: unknown) => (k === 'correlationId' ? undefined : v));
  return JSON.parse(text.split(asked).join('<asked>'));
}

const nodesOf = (answer: Record<string, unknown>): { id: string; name: string }[] => {
  const result = answer['result'] as { nodes?: { id: string; name: string }[] } | undefined;
  return result?.nodes ?? [];
};

describe('view.get of a view the actor cannot see', () => {
  const hidden: [string, string, string][] = [
    ['a private team’s view, for a user outside it', 'ana', ids.sec],
    ['another user’s personal view, for a team member', 'sam', ids.personal],
    ['another user’s personal view, for an Admin', 'root', ids.personal],
  ];

  it.each(hidden)('answers %s exactly as an unknown id', async (_label, who, id) => {
    const missing = randomUUID();
    const a = await run('view.get', { view: id }, actor(who));
    const b = await run('view.get', { view: missing }, actor(who));
    expect(a['ok']).toBe(false);
    expect(shape(a, id)).toEqual(shape(b, missing));
  });

  it('answers a hidden name exactly as an unknown name', async () => {
    const a = await run('view.get', { view: NAMES.sec }, actor('ana'));
    const b = await run('view.get', { view: 'Nonexistent board' }, actor('ana'));
    expect(a['ok']).toBe(false);
    expect(shape(a, NAMES.sec)).toEqual(shape(b, 'Nonexistent board'));
  });

  it('shows the owner and a team member their own views, with the view’s details', async () => {
    const own = await run('view.get', { view: ids.personal }, actor('ana'));
    expect(own).toMatchObject({
      ok: true,
      result: { id: ids.personal, scope: 'personal', team: null, owner: { id: ana } },
    });
    const sec = await run('view.get', { view: NAMES.sec }, actor('sam'));
    expect(sec).toMatchObject({
      ok: true,
      result: { id: ids.sec, scope: 'team', team: { key: 'SEC' } },
    });
  });
});

describe('view.list', () => {
  it('holds the views the actor sees and none other', async () => {
    const outsider = await run('view.list', {}, actor('root'));
    expect(
      nodesOf(outsider)
        .map((v) => v.id)
        .sort(),
    ).toEqual([ids.workspace, ids.eng, ids.dupWorkspace, ids.damaged].sort());
    const text = JSON.stringify(outsider);
    for (const hiddenValue of [ids.sec, ids.personal, ids.dupSec, ids.dupPersonal, NAMES.sec]) {
      expect(text).not.toContain(hiddenValue);
    }
    const owner = await run('view.list', {}, actor('ana'));
    expect(
      nodesOf(owner)
        .map((v) => v.id)
        .sort(),
    ).toEqual(
      [ids.workspace, ids.eng, ids.personal, ids.dupWorkspace, ids.dupPersonal, ids.damaged].sort(),
    );
    const member = await run('view.list', {}, actor('sam'));
    expect(nodesOf(member).map((v) => v.id)).not.toContain(ids.personal);
    expect(nodesOf(member).map((v) => v.id)).toContain(ids.sec);
  });

  it('pages over visible views only: a hidden one never shifts a page, cursor or hasNextPage (4 pages of 1)', async () => {
    const seen: string[] = [];
    const pages: number[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const answer = await run(
        'view.list',
        { limit: 1, ...(cursor ? { cursor } : {}) },
        actor('root'),
      );
      const result = answer['result'] as {
        nodes: { id: string }[];
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
      expect(result.nodes.length).toBeLessThanOrEqual(1);
      for (const node of result.nodes) seen.push(node.id);
      expect(JSON.stringify(answer)).not.toContain(NAMES.sec);
      pages.push(result.nodes.length);
      if (!result.pageInfo.hasNextPage) break;
      cursor = result.pageInfo.endCursor ?? undefined;
    }
    expect(pages).toEqual([1, 1, 1, 1]);
    expect(seen.sort()).toEqual([ids.workspace, ids.eng, ids.dupWorkspace, ids.damaged].sort());
  });

  it('answers a filter on a hidden scope or team like one that matches nothing', async () => {
    const personal = await run('view.list', { scope: 'personal' }, actor('root'));
    expect(nodesOf(personal)).toEqual([]);
    const none = await run('view.list', { scope: 'personal' }, actor('sam'));
    expect(nodesOf(none)).toEqual([]);
    const secFromOutside = await run('view.list', { team: 'SEC' }, actor('ana'));
    const missingTeam = await run('view.list', { team: 'ZZZ' }, actor('ana'));
    expect(secFromOutside['ok']).toBe(false);
    expect(shape(secFromOutside, 'SEC')).toEqual(shape(missingTeam, 'ZZZ'));
  });

  it('orders by name over visible views, so a hidden name changes nothing', async () => {
    const answer = await run(
      'view.list',
      { orderBy: { field: 'name', direction: 'asc' } },
      actor('root'),
    );
    const names = nodesOf(answer).map((v) => v.name);
    expect(names).toEqual([...names].sort((x, y) => x.localeCompare(y)));
  });
});

describe('two views of one name', () => {
  it('are ambiguous only for an actor who sees more than one', async () => {
    // root sees only the workspace "Twin": no ambiguity.
    const root1 = await run('view.get', { view: NAMES.dup }, actor('root'));
    expect(root1).toMatchObject({ ok: true, result: { id: ids.dupWorkspace } });
    // ana sees the workspace "Twin" and her personal "Twin": ambiguous, candidates are hers.
    const ana1 = await run('view.get', { view: NAMES.dup }, actor('ana'));
    expect(ana1['ok']).toBe(false);
    const text = JSON.stringify(ana1);
    expect(text).toContain('2 views are named');
    expect(text).not.toContain(ids.dupSec);
    // sam sees the workspace and the SEC "Twin", not ana's personal one.
    const sam1 = await run('view.get', { view: NAMES.dup }, actor('sam'));
    expect(JSON.stringify(sam1)).toContain('2 views are named');
    expect(JSON.stringify(sam1)).not.toContain(ids.dupPersonal);
  });
});

describe('a key limited to some teams (SPEC-021 §5.2, E19)', () => {
  it('never reads a personal view, not even its owner’s, by id, by name or in a list', async () => {
    for (const teamIds of [[h.teams.eng], [], null] as const) {
      const limited = teamIds !== null;
      const get = await run('view.get', { view: ids.personal }, keyFor('ana', teamIds));
      const list = await run('view.list', {}, keyFor('ana', teamIds));
      const listed = nodesOf(list).map((v) => v.id);
      if (limited) {
        expect(get['ok'], JSON.stringify(teamIds)).toBe(false);
        expect(listed).not.toContain(ids.personal);
        expect(listed).not.toContain(ids.dupPersonal);
      } else {
        // `teamIds: null` means every team: the owner's key reads her personal view.
        expect(get['ok']).toBe(true);
        expect(listed).toContain(ids.personal);
      }
    }
  });

  it('answers a personal view for a limited key exactly as an unknown id', async () => {
    const missing = randomUUID();
    const a = await run('view.get', { view: ids.personal }, keyFor('ana', [h.teams.eng]));
    const b = await run('view.get', { view: missing }, keyFor('ana', [h.teams.eng]));
    expect(shape(a, ids.personal)).toEqual(shape(b, missing));
  });

  it('reads workspace views and its teams’ views, and no other team’s', async () => {
    const eng = nodesOf(await run('view.list', {}, keyFor('ana', [h.teams.eng]))).map((v) => v.id);
    expect(eng.sort()).toEqual([ids.workspace, ids.eng, ids.dupWorkspace, ids.damaged].sort());
    const secKey = nodesOf(await run('view.list', {}, keyFor('sam', [h.teams.sec]))).map(
      (v) => v.id,
    );
    expect(secKey).toContain(ids.sec);
    expect(secKey).not.toContain(ids.eng);
  });

  it('reads workspace views only for a key with an empty team list', async () => {
    const answer = await run('view.list', {}, keyFor('ana', []));
    expect(
      nodesOf(answer)
        .map((v) => v.id)
        .sort(),
    ).toEqual([ids.workspace, ids.dupWorkspace, ids.damaged].sort());
    const team = await run('view.get', { view: ids.eng }, keyFor('ana', []));
    expect(team['ok']).toBe(false);
  });

  it('answers a personal view by name, the owner’s own included, as an unknown name', async () => {
    for (const teamIds of [[h.teams.eng], []] as const) {
      const a = await run('view.get', { view: NAMES.personal }, keyFor('ana', teamIds));
      const b = await run('view.get', { view: 'Nonexistent view' }, keyFor('ana', teamIds));
      expect(a['ok'], JSON.stringify(teamIds)).toBe(false);
      expect(shape(a, NAMES.personal)).toEqual(shape(b, 'Nonexistent view'));
    }
    // A key for every team reads it, so the test above is about the limit, not the name.
    const all = await run('view.get', { view: NAMES.personal }, keyFor('ana', null));
    expect(all).toMatchObject({ ok: true, result: { id: ids.personal } });
  });

  it('finds the visible view when a visible and a hidden view share a name', async () => {
    // ana's key for ENG sees the workspace "Twin"; her personal "Twin" and SEC's are hidden.
    for (const teamIds of [[h.teams.eng], []] as const) {
      const answer = await run('view.get', { view: NAMES.dup }, keyFor('ana', teamIds));
      expect(answer, JSON.stringify(teamIds)).toMatchObject({
        ok: true,
        result: { id: ids.dupWorkspace },
      });
    }
    // The same for a key of sam limited to SEC: workspace and SEC "Twin" are both visible.
    const both = await run('view.get', { view: NAMES.dup }, keyFor('sam', [h.teams.sec]));
    expect(JSON.stringify(both)).toContain('2 views are named');
  });

  it('never shows a team the owner is not in, even through a key for that team', async () => {
    const answer = await run('view.list', {}, keyFor('ana', [h.teams.sec]));
    expect(
      nodesOf(answer)
        .map((v) => v.id)
        .sort(),
    ).toEqual([ids.workspace, ids.dupWorkspace, ids.damaged].sort());
    expect(JSON.stringify(answer)).not.toContain(NAMES.sec);
  });
});

describe('a view whose stored filter cannot be read', () => {
  const nothing = { or: [] };

  it('is returned by view.get with a filter that matches no issues', async () => {
    const answer = await run('view.get', { view: 'Damaged' }, actor('root'));
    expect(answer).toMatchObject({ ok: true, result: { id: ids.damaged, filters: nothing } });
  });

  it('is listed with the same filter, and the other views on the page are unaffected', async () => {
    const answer = await run('view.list', {}, actor('root'));
    const nodes = (answer['result'] as { nodes: { id: string; filters: unknown }[] }).nodes;
    const filters = Object.fromEntries(nodes.map((v) => [v.id, v.filters]));
    expect(filters[ids.damaged]).toEqual(nothing);
    for (const id of [ids.workspace, ids.eng, ids.dupWorkspace]) {
      expect(filters[id], id).toEqual({ and: [] });
    }
  });

  it('is not changed in the database by a read', async () => {
    await run('view.get', { view: 'Damaged' }, actor('root'));
    const { rows } = await h.pool.query<{ filters: unknown }>(
      'SELECT filters FROM custom_views WHERE id = $1',
      [ids.damaged],
    );
    expect(rows[0]?.filters).toEqual({ bogus: 1 });
  });
});

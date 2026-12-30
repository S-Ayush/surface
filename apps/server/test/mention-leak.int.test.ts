// PLAN-041 S2 leak test (SPEC-041 §5, AC-4, AC-5, AC-8, E-10; permissions.md §5; CLAUDE.md rule 4;
// not held, plans README §6). A private SEC issue and project carry canary names. A public ENG
// issue, comment and project mention them, through the real operations. For a user outside SEC (a
// Member and an Admin) and for a key limited to ENG:
// - Markdown outputs say "Inaccessible issue" and "Inaccessible project", byte for byte as for a
//   deleted issue and a made-up id, and hold no canary, identifier or team key;
// - a SEC identifier typed in Markdown is left as text exactly like one that doesn't exist;
// - the stored documents hold ids only, and the search text and outbox events hold no label.
// The SEC member sees the names, so the answers come from visibility, not a broken path.
// S6 adds the sync deltas, API search and notification sweeps.
import { randomUUID } from 'node:crypto';
import type { Actor } from '@surface/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { syncRepo, type Repo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;

const ana = randomUUID(); // a Member of ENG only
const zoe = randomUUID(); // an Admin, member of ENG only
const sam = randomUUID(); // a member of private SEC and of ENG
let anaActor: Actor;
let zoeActor: Actor;
let samActor: Actor;
let samKeyActor: Actor;

const secIssue = uuidv7();
const deletedIssue = uuidv7();
const engIssue = uuidv7();
const engComment = uuidv7();
const secProject = uuidv7();
const engProject = uuidv7();
const madeUp = uuidv7();
const CANARY = 'CANARY rotate the leaked key';
const PROJECT_CANARY = 'CANARY vault';
let secIdentifier: string;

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

async function ok<T>(operation: string, input: object, actor: Actor): Promise<T> {
  const result = await executor.execute(operation, input, actor);
  if (!result.ok) throw new Error(`${operation}: ${result.error.message}`);
  return result.result as T;
}

const mentionMarkdown = (kind: string, id: string) =>
  `[${CANARY} claimed label](surface:${kind}/${id})`;

const mentions = () =>
  [secIssue, deletedIssue, madeUp].map((id) => mentionMarkdown('issue', id)).join(' ') +
  ` ${mentionMarkdown('project', secProject)} ${mentionMarkdown('project', madeUp)}`;

/** What the three issues and two projects read as, for someone who can see none of them. */
const inaccessible = () =>
  [secIssue, deletedIssue, madeUp]
    .map((id) => `[Inaccessible issue](surface:issue/${id})`)
    .join(' ') +
  ` [Inaccessible project](surface:project/${secProject})` +
  ` [Inaccessible project](surface:project/${madeUp})`;

beforeAll(async () => {
  h = await executorHarness();
  await transaction(async (repo) => {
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
      [h.teams.eng, sam],
      [h.teams.sec, sam],
    ] as const) {
      await repo.insert('TeamMembership', { id: randomUUID(), teamId, userId, syncGroups: [] });
    }
  });
  const publicTeams = [h.teams.eng];
  const eng = { teamId: h.teams.eng, private: false };
  anaActor = actorFor({ id: ana, memberships: [eng], publicTeams });
  zoeActor = actorFor({ id: zoe, role: 'admin', memberships: [eng], publicTeams });
  const samUser = {
    id: sam,
    memberships: [eng, { teamId: h.teams.sec, private: true }],
    publicTeams,
  };
  samActor = actorFor(samUser);
  samKeyActor = actorFor(samUser, {
    kind: 'api',
    apiKey: { id: 'key-1', permissions: null, teamIds: [h.teams.eng], allowDestructive: true },
  });

  executor = testExecutor(h.pool).executor;
  const secret = await ok<{ identifier: string }>(
    'issue.create',
    { id: secIssue, team: 'SEC', title: CANARY },
    samActor,
  );
  secIdentifier = secret.identifier;
  await ok('issue.create', { id: deletedIssue, team: 'ENG', title: 'Gone' }, anaActor);
  await ok('issue.delete', { issue: deletedIssue }, anaActor);
  await ok('project.create', { id: secProject, team: 'SEC', name: PROJECT_CANARY }, samActor);
  await ok('project.create', { id: engProject, team: 'ENG', name: 'Launch' }, anaActor);
  await ok(
    'issue.create',
    { id: engIssue, team: 'ENG', title: 'Public', description: mentions() },
    anaActor,
  );
  await ok('comment.create', { id: engComment, issue: engIssue, body: mentions() }, anaActor);
  await ok(
    'project.updateOverview',
    { project: engProject, baseVersion: 1, overview: mentions() },
    anaActor,
  );
});

afterAll(async () => {
  await h.close();
});

/** Every Markdown output that carries the mentions. */
async function markdownFor(actor: Actor): Promise<string[]> {
  const issue = await ok<{ description: { markdown: string } }>(
    'issue.get',
    { issue: engIssue },
    actor,
  );
  const comments = await ok<{ nodes: { body: { markdown: string } }[] }>(
    'comment.list',
    { issue: engIssue },
    actor,
  );
  const project = await ok<{ overview: { markdown: string } }>(
    'project.get',
    { project: engProject },
    actor,
  );
  return [
    issue.description.markdown,
    comments.nodes[0]?.body.markdown ?? '',
    project.overview.markdown,
  ];
}

describe('mentions of things the reader cannot see (AC-5)', () => {
  it.each([
    ['a Member outside SEC', () => anaActor],
    ['an Admin outside SEC', () => zoeActor],
    ['a SEC member through a key limited to ENG', () => samKeyActor],
  ])('reads alike for private, deleted and made-up ids for %s', async (_, actor) => {
    for (const markdown of await markdownFor(actor())) {
      expect(markdown).toBe(inaccessible());
      expect(markdown).not.toContain('CANARY');
      expect(markdown).not.toContain(secIdentifier);
    }
  });

  it('shows the SEC member the identifier and the project name', async () => {
    for (const markdown of await markdownFor(samActor)) {
      expect(markdown).toContain(`[${secIdentifier}](surface:issue/${secIssue})`);
      expect(markdown).toContain(`[${PROJECT_CANARY}](surface:project/${secProject})`);
    }
  });

  it('stores no label, and puts none in search text or events (AC-6)', async () => {
    const { rows } = await h.pool.query<{ value: string }>(`
      SELECT description::text AS value FROM issue_content
      UNION ALL SELECT body::text FROM comments
      UNION ALL SELECT overview::text FROM project_content
      UNION ALL SELECT text FROM issue_search_text
      UNION ALL SELECT text FROM comment_search_text`);
    for (const { value } of rows) expect(value).not.toContain('claimed label');
    const events = await h.pool.query<{ value: string }>(
      "SELECT coalesce(data::text, '') || coalesce(changes::text, '') AS value FROM event_outbox",
    );
    for (const { value } of events.rows) expect(value).not.toContain('claimed label');
  });
});

describe('an identifier the author cannot see (AC-8)', () => {
  it.each([
    ['a Member outside SEC', () => anaActor],
    ['a SEC member through a key limited to ENG', () => samKeyActor],
  ])('is left as text like one that does not exist, for %s', async (_, actor) => {
    const stored = async (text: string) => {
      const comment = await ok<{ body: { json: unknown } }>(
        'comment.create',
        { issue: engIssue, body: text },
        actor(),
      );
      return JSON.stringify(comment.body.json);
    };
    expect(await stored(`see ${secIdentifier}`)).toBe(
      (await stored('see SEC-999999')).replace('SEC-999999', secIdentifier),
    );
  });

  it('becomes a mention for the SEC member', async () => {
    const comment = await ok<{ body: { json: unknown } }>(
      'comment.create',
      { issue: engIssue, body: `see ${secIdentifier}` },
      samActor,
    );
    expect(JSON.stringify(comment.body.json)).toContain(secIssue);
  });
});

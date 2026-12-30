// PLAN-041 S2 leak test (SPEC-041 §5, AC-4, AC-5, AC-8, E-10; permissions.md §5; CLAUDE.md rule 4;
// not held, plans README §6). A private SEC issue and project carry canary names. A public ENG
// issue, comment and project mention them, through the real operations. For a user outside SEC (a
// Member and an Admin) and for a key limited to ENG:
// - Markdown outputs say "Inaccessible issue" and "Inaccessible project", byte for byte as for a
//   deleted issue and a made-up id, and hold no canary, identifier or team key;
// - a SEC identifier typed in Markdown is left as text exactly like one that doesn't exist;
// - nothing stored outside SEC (documents, search text, history, events, sync rows) holds a SEC
//   identifier, title or project name, even when a SEC member wrote it;
// - the same holds through POST /api/ops and MCP with a key limited to ENG, in error bodies, in a
//   replay after access shrank and after a private issue moves to a public team (E-10).
// The SEC member sees the names, so the answers come from visibility, not a broken path.
// S6 adds the sync deltas, API search and notification sweeps.
import { randomUUID } from 'node:crypto';
import { teamGroup, type Actor } from '@surface/domain';
import { ALL_OPERATIONS, createRegistry } from '@surface/operations';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { Lifecycle } from '../src/lifecycle.js';
import { createLogger } from '../src/logger.js';
import { runExecute } from '../src/mcp/execute.js';
import type { ToolContext } from '../src/mcp/tool-kit.js';
import { syncRepo, type Repo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor, captureLogs, headerActor, testConfig } from './helpers.js';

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
const secComment = uuidv7();
/** The issue and project the SEC member writes from: mentions in them are of things they see. */
const samIssue = uuidv7();
const samProject = uuidv7();
let bothTeams: { teamId: string; private: boolean }[];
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
  bothTeams = [eng, { teamId: h.teams.sec, private: true }];
  const samUser = { id: sam, memberships: bothTeams, publicTeams };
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
  await ok('comment.create', { id: secComment, issue: secIssue, body: CANARY }, samActor);

  // The author who can see everything: the labels must still not be stored outside SEC.
  const all = `${secIdentifier} ${mentions()}`;
  await ok(
    'issue.create',
    { id: samIssue, team: 'ENG', title: 'Notes', description: all },
    samActor,
  );
  await ok(
    'issue.updateDescription',
    { issue: samIssue, baseVersion: 1, description: `again ${all}` },
    samActor,
  );
  await ok('comment.create', { issue: samIssue, body: all }, samActor);
  await ok('project.create', { id: samProject, team: 'ENG', name: 'Notes' }, samActor);
  await ok(
    'project.updateOverview',
    { project: samProject, baseVersion: 1, overview: all },
    samActor,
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
});

/**
 * Every stored text outside SEC: documents, search text, history, events and what sync sends to
 * anyone who isn't in SEC.
 */
async function storedOutsideSec(): Promise<{ source: string; value: string }[]> {
  const { rows } = await h.pool.query<{ source: string; value: string }>(
    `SELECT 'issue_content' AS source, description::text AS value
       FROM issue_content WHERE team_id <> $1
     UNION ALL SELECT 'comments', body::text FROM comments WHERE team_id <> $1
     UNION ALL SELECT 'project_content', overview::text
       FROM project_content WHERE NOT sync_groups && $2::text[]
     UNION ALL SELECT 'issue_search_text', s.description_text
       FROM issue_search_text s JOIN issues i ON i.id = s.issue_id WHERE i.team_id <> $1
     UNION ALL SELECT 'comment_search_text', s.text
       FROM comment_search_text s JOIN comments c ON c.id = s.comment_id WHERE c.team_id <> $1
     UNION ALL SELECT 'issue_history', changes::text FROM issue_history WHERE team_id <> $1
     UNION ALL SELECT 'event_outbox',
         subject::text || coalesce(data::text, '') || coalesce(changes::text, '')
       FROM event_outbox WHERE subject ->> 'id' <> ALL($3::text[])
     UNION ALL SELECT 'sync_log', coalesce(data::text, '')
       FROM sync_log WHERE NOT groups && $2::text[]`,
    [h.teams.sec, [teamGroup(h.teams.sec)], [secIssue, secProject, secComment, h.teams.sec]],
  );
  return rows;
}

describe('what is stored outside the private team (AC-5, AC-6)', () => {
  it('holds no private identifier, title or project name, even when its author sees them', async () => {
    const rows = await storedOutsideSec();
    // Each source has something to look at, so an empty table can't pass for a clean one.
    expect([...new Set(rows.map((row) => row.source))].sort()).toEqual([
      'comment_search_text',
      'comments',
      'event_outbox',
      'issue_content',
      'issue_history',
      'issue_search_text',
      'project_content',
      'sync_log',
    ]);
    const leaks = rows.filter(
      ({ value }) =>
        value.includes(CANARY) ||
        value.includes(PROJECT_CANARY) ||
        value.includes('claimed label') ||
        /\bSEC-\d/.test(value),
    );
    expect(leaks).toEqual([]);
  });
});

describe('a key limited to the public team (AC-5)', () => {
  it('reads the fallbacks through POST /api/ops', async () => {
    const app = await buildApp({
      config: testConfig(),
      lifecycle: new Lifecycle(),
      logger: createLogger(testConfig(), captureLogs().stream),
      info: { version: '9.9.9', commit: 'test' },
      ops: {
        registry: createRegistry(ALL_OPERATIONS),
        resolveActor: headerActor({ key: samKeyActor }),
        createExecutor: () => testExecutor(h.pool).executor,
      },
    });
    try {
      for (const [operation, input] of [
        ['issue.get', { issue: engIssue }],
        ['comment.list', { issue: engIssue }],
        ['project.get', { project: engProject }],
      ] as const) {
        const response = await app.inject({
          method: 'POST',
          url: `/api/ops/${operation}`,
          headers: { 'x-test-actor': 'key' },
          payload: { input },
        });
        expect(response.statusCode).toBe(200);
        expect(response.body).toContain(`[Inaccessible issue](surface:issue/${secIssue})`);
        expect(response.body).not.toContain('CANARY');
        expect(response.body).not.toContain(secIdentifier);
      }
    } finally {
      await app.close();
    }
  });

  it('reads the fallbacks through MCP', async () => {
    const ctx: ToolContext = {
      actor: { ...samKeyActor, kind: 'mcp' },
      executor,
      readOnly: false,
      correlationId: 'corr',
      log: { error: () => undefined },
    };
    for (const [operation, input] of [
      ['issue.get', { issue: engIssue }],
      ['comment.list', { issue: engIssue }],
      ['project.get', { project: engProject }],
    ] as const) {
      const result = await runExecute(ctx, { operation, input, maxKb: 100 });
      const text = result.content[0]?.text ?? '';
      expect(text).toContain(`[Inaccessible issue](surface:issue/${secIssue})`);
      expect(text).not.toContain('CANARY');
      expect(text).not.toContain(secIdentifier);
    }
  });
});

describe('error bodies (AC-5)', () => {
  it('name nothing private', async () => {
    const refused: [string, object][] = [
      ['issue.get', { issue: secIssue }],
      ['comment.create', { issue: secIssue, body: mentions() }],
      ['issue.updateDescription', { issue: engIssue, baseVersion: 99, description: mentions() }],
      ['project.updateOverview', { project: engProject, baseVersion: 99, overview: mentions() }],
      ['comment.create', { issue: engIssue, body: mentions().repeat(400) }],
    ];
    for (const [operation, input] of refused) {
      const result = await executor.execute(operation, input, anaActor);
      expect(result.ok).toBe(false);
      const body = JSON.stringify(result);
      expect(body).not.toContain('CANARY');
      expect(body).not.toContain(secIdentifier);
    }
  });
});

describe('a stored change replayed after access shrinks (SPEC-061 §4.7)', () => {
  it.each([
    ['comment.create', () => ({ issue: engIssue, body: `see ${secIdentifier} ${mentions()}` })],
    ['issue.create', () => ({ team: 'ENG', title: 'Replayed', description: mentions() })],
  ])('shows no label of %s again', async (operation, input) => {
    const key = (memberships: typeof bothTeams) =>
      actorFor(
        { id: sam, memberships, publicTeams: [h.teams.eng] },
        {
          kind: 'api',
          apiKey: { id: 'key-2', permissions: null, teamIds: null, allowDestructive: true },
        },
      );
    const options = { clientMutationId: `mention-${operation}` };
    const first = await executor.execute(operation, input(), key(bothTeams), options);
    // The first answer holds the label, so there is something a replay could give away.
    expect(JSON.stringify(first)).toContain(secIdentifier);
    const again = await executor.execute(operation, input(), key(bothTeams.slice(0, 1)), options);
    expect(again).toMatchObject({ ok: true, replayed: true });
    const body = JSON.stringify(again);
    expect(body).toContain('access_changed');
    expect(body).not.toContain(secIdentifier);
    expect(body).not.toContain('CANARY');
  });
});

describe('a person outside the team mentioned inside it (AC-4)', () => {
  it('gets the id in the event and nothing they can read', async () => {
    const id = uuidv7();
    await ok('comment.create', { id, issue: secIssue, body: 'ask @ana' }, samActor);
    const events = await h.pool.query<{ data: { mentioned?: string[] } }>(
      "SELECT data FROM event_outbox WHERE type = 'comment.created' AND subject ->> 'id' = $1",
      [id],
    );
    expect(events.rows.map((row) => row.data.mentioned)).toEqual([[ana]]);
    const reaching = await h.pool.query(
      `SELECT 1 FROM sync_log
        WHERE coalesce(data::text, '') || model_id::text LIKE '%' || $1 || '%'
          AND NOT groups <@ $2::text[]`,
      [id, [teamGroup(h.teams.sec)]],
    );
    expect(reaching.rows).toEqual([]);
    expect((await executor.execute('comment.list', { issue: secIssue }, anaActor)).ok).toBe(false);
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

describe('a private issue moved to a public team (E-10, ADR-0036)', () => {
  const movedIssue = uuidv7();
  let before: string;
  let after: string;

  const mentionedEvents = async () =>
    (await h.pool.query("SELECT id FROM event_outbox WHERE data ? 'mentioned'")).rowCount;
  const linksTo = async (text: string, actor: Actor) => {
    const comment = await ok<{ body: { json: unknown; markdown: string } }>(
      'comment.create',
      { issue: engIssue, body: `see ${text}` },
      actor,
    );
    return comment.body;
  };

  beforeAll(async () => {
    const created = await ok<{ identifier: string }>(
      'issue.create',
      {
        id: movedIssue,
        team: 'SEC',
        title: 'Moving',
        description: `@ana ${mentions()}`,
      },
      samActor,
    );
    before = created.identifier;
    const count = await mentionedEvents();
    const moved = await ok<{ identifier: string }>(
      'issue.moveTeam',
      { issue: movedIssue, team: 'ENG' },
      samActor,
    );
    after = moved.identifier;
    // The move mentions nobody again.
    expect(await mentionedEvents()).toBe(count);
  });

  it('still hides what its description mentions', async () => {
    const issue = await ok<{ description: { markdown: string } }>(
      'issue.get',
      { issue: movedIssue },
      anaActor,
    );
    expect(issue.description.markdown).toBe(`@ana ${inaccessible()}`);
  });

  it('does not link its old identifier for someone outside the private team', async () => {
    expect(JSON.stringify((await linksTo(before, anaActor)).json)).not.toContain(movedIssue);
    expect((await linksTo(after, anaActor)).markdown).toContain(
      `[${after}](surface:issue/${movedIssue})`,
    );
    // The new identifier is what a mention of it reads as, never the old one.
    expect((await linksTo(after, anaActor)).markdown).not.toContain(before);
    expect(JSON.stringify((await linksTo(before, samActor)).json)).toContain(movedIssue);
  });
});

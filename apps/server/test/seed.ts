/**
 * The seed fixture that operation examples run against (SPEC-003 §11 rule 2). Examples name
 * things the way people do ("ENG", "me", "iris@example.com"), so the seed must hold what they
 * name. Each plan adds what its examples name.
 *
 * PLAN-001 S8: the actor (an Admin and a member of ENG), team ENG with its workflow, and a
 * second user, Iris. Written through the repo, like the handlers write. Seeded once per
 * database, and examples run in registry order, so they share it: an example that changes a
 * row changes it for the ones after (`team.update` renames ENG; `team.leave` then `team.join`
 * leave the actor a member, as the actor's `memberships` say).
 *
 * PLAN-001 S7: the workspace (`workspace.get`, `workspace.update` renames it). The `user.setRole`
 * examples make Iris an Admin and then a Member again.
 *
 * PLAN-001 S5 (session E): a pending invite with a fixed id, which the `invite.revoke` example
 * revokes. `invite.create`'s example invites new.person@example.com, who has no account.
 *
 * PLAN-011 S4: issues ENG-1 to ENG-3; the issue examples read them and `issue.update` edits ENG-1.
 *
 * PLAN-015 S2: ENG-4, deleted, with a comment and a reaction: `issue.purge`'s example purges it.
 *
 * PLAN-011 S6: each issue's IssueContent (empty, version 1) and search text; no history entries.
 * `issue.updateDescription`'s example saves ENG-2's description from version 1.
 *
 * PLAN-013 S3: on ENG-1, a thread of the actor's with a reply by Iris (`SEED_COMMENTS.thread`), a
 * thread of Iris's the actor resolved, and a comment of the actor's with no replies. The comment
 * examples run in registry order: edit and resolve the first thread, reopen the second, delete the
 * last comment.
 *
 * PLAN-013 S4: Iris's reactions on that first thread (👍) and on ENG-1 itself (🎉).
 *
 * PLAN-014 S4a: the actor's unclaimed `attachment` upload (`SEED_FILES.upload`), which
 * `attachment.createFile`'s example attaches to ENG-1; on ENG-1, a file attachment
 * (`SEED_ATTACHMENTS.file`, its file `SEED_FILES.attached` with a preview `SEED_FILES.preview`),
 * which `attachment.delete`'s example removes, and a link (`SEED_ATTACHMENTS.link`), which
 * `attachment.update`'s example renames. The `files` rows are server-only (plain SQL); no bytes.
 *
 * PLAN-021 S4: three views of the actor's (`SEED_VIEWS`): a workspace view `Open bugs`, an ENG view
 * `ENG roadmap` and a personal view `My queue`. `view.get`'s example reads the first by name.
 *
 * PLAN-001 S6 (session E, agreed with A): the actor's password and a second session of theirs.
 * `session.revoke`'s example ends that session, and `user.changePassword`'s example changes the
 * password from `SEED_PASSWORD`.
 */
import { randomUUID } from 'node:crypto';
import {
  EMPTY_TEMPLATE_DATA,
  DEFAULT_VIEW_STATE,
  EMPTY_DOC,
  reactionId,
  type Actor,
} from '@surface/domain';
import { docToText, markdownToDoc } from '@surface/editor/schema';
import { drizzle } from 'drizzle-orm/node-postgres';
import { seedTeamWorkflow, teamWorkflow } from '../src/handlers/teams/seed.js';
import { newIssuePosition } from '../src/issues/numbering.js';
import { syncRepo } from '../src/sync/repo.js';
import type { TestDatabase } from './db.js';
import { actorFor } from './helpers.js';

export interface SeedFixture {
  /** Who runs the examples: an Admin, so permission checks pass where the data allows. */
  readonly actor: Actor;
  readonly users: { readonly me: string; readonly iris: string };
  readonly teams: { readonly eng: string };
}

/** The pending invite `invite.revoke`'s example names (`packages/operations/src/ops/invite.ts`). */
export const SEED_INVITE_ID = '01930000-0000-7000-8000-000000000501';

/** The session `session.revoke`'s example names (`packages/operations/src/ops/session.ts`). */
export const SEED_SESSION_ID = '01930000-0000-7000-8000-000000000601';

/**
 * The session the seed actor is signed in with (`actor.sessionId`), which `apiKey.create`'s
 * example needs: it checks that the session still exists. No example ends it
 * (`session.revoke`'s ends `SEED_SESSION_ID`, and the others keep the actor's own).
 */
export const SEED_CURRENT_SESSION_ID = '01930000-0000-7000-8000-000000000602';

/** The key `apiKey.revoke`'s example names (`packages/operations/src/ops/api-key.ts`), the actor's. */
export const SEED_API_KEY_ID = '01930000-0000-7000-8000-000000000a01';

/**
 * The comments the comment examples name (`packages/operations/src/ops/comment.ts`), on ENG-1.
 * Ids in creation order, so `comment.list` lists them in this order.
 */
export const SEED_COMMENTS = {
  thread: '01930000-0000-7000-8000-000000000701',
  reply: '01930000-0000-7000-8000-000000000702',
  resolvedThread: '01930000-0000-7000-8000-000000000703',
  single: '01930000-0000-7000-8000-000000000704',
} as const;

/**
 * The actor's password, which `user.changePassword`'s example gives as the current one. Test
 * only: it never ships (this file is outside `src/`), and it guards nothing.
 */
/** The actor's inbox row for ENG-1, which the `notification.*` examples act on. */
export const SEED_NOTIFICATION_ID = '01930000-0000-7000-8000-000000000b01';
export const SEED_PASSWORD = 'seed-password-not-secret';

/** The files the attachment examples name (`packages/operations/src/ops/attachment.ts`). */
export const SEED_FILES = {
  upload: '01930000-0000-7000-8000-000000000801',
  attached: '01930000-0000-7000-8000-000000000802',
  preview: '01930000-0000-7000-8000-000000000805',
} as const;

/** The attachments on ENG-1 the attachment examples name. */
export const SEED_ATTACHMENTS = {
  link: '01930000-0000-7000-8000-000000000803',
  file: '01930000-0000-7000-8000-000000000804',
} as const;

/** The views the view examples name (`packages/operations/src/ops/view.ts`), all the actor's. */
export const SEED_VIEWS = {
  workspace: '01930000-0000-7000-8000-000000000901',
  team: '01930000-0000-7000-8000-000000000902',
  personal: '01930000-0000-7000-8000-000000000903',
} as const;
export const SEED_TEMPLATE_ID = '01930000-0000-7000-8000-000000000911';

/** argon2id of `SEED_PASSWORD`, computed once so seeding does no hashing. */
const SEED_PASSWORD_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$ILoquvZtUDFkYznV2ZZTVQ$vmKgU2G0VG8bHpy7GgrQJQrob4gcMjEAK3amW3vJvaQ';

const seeded = new WeakMap<TestDatabase, Promise<SeedFixture>>();

export function seedFixture(db: TestDatabase): Promise<SeedFixture> {
  let fixture = seeded.get(db);
  if (!fixture) {
    fixture = seed(db);
    seeded.set(db, fixture);
  }
  return fixture;
}

async function seed(db: TestDatabase): Promise<SeedFixture> {
  const users = { me: randomUUID(), iris: randomUUID() };
  const teams = { eng: randomUUID() };
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const tx = drizzle({ client, casing: 'snake_case' });
    const repo = syncRepo(tx, new Date());
    await repo.insert('Workspace', { id: randomUUID(), name: 'Surface', syncGroups: [] });
    await repo.insert('User', {
      id: users.me,
      email: 'ada@example.com',
      name: 'Ada Admin',
      displayName: 'ada',
      role: 'admin',
      syncGroups: [],
    });
    await repo.insert('User', {
      id: users.iris,
      email: 'iris@example.com',
      name: 'Iris',
      displayName: 'iris',
      syncGroups: [],
    });
    const workflow = teamWorkflow(teams.eng);
    await repo.insert('Team', {
      id: teams.eng,
      key: 'ENG',
      name: 'Engineering',
      defaultStatusId: workflow.defaultStatusId,
      syncGroups: [],
    });
    const statuses = await seedTeamWorkflow(repo, workflow);
    await repo.insert('TeamMembership', {
      id: randomUUID(),
      teamId: teams.eng,
      userId: users.me,
      syncGroups: [],
    });
    // PLAN-011 S4: ENG-1 to ENG-3, numbered and ordered like `issue.create` does.
    const issueIds: string[] = [];
    const statusNamed = (name: string) => {
      const status = statuses.find((s) => s.name === name);
      if (!status) throw new Error(`The seed workflow has no ${name} status`);
      return status.id;
    };
    for (const [title, status, assigneeId] of [
      ['Fix the login redirect loop', 'Todo', null],
      ['Add keyboard shortcuts to the issue list', 'In Progress', users.me],
      ['Write the onboarding guide', 'Backlog', users.iris],
    ] as const) {
      const { number, sortOrder } = await newIssuePosition(tx, teams.eng);
      issueIds.push(
        (
          await repo.insert('Issue', {
            id: randomUUID(),
            teamId: teams.eng,
            number,
            title,
            statusId: statusNamed(status),
            assigneeId,
            sortOrder,
            creatorId: users.me,
            startedAt: status === 'In Progress' ? new Date() : null,
          })
        ).id,
      );
    }
    // PLAN-015 S2: ENG-4, deleted by the actor, with a comment and Iris's reaction on it, which
    // `issue.purge`'s example purges with its content rows.
    let eng4Id = '';
    {
      const { number, sortOrder } = await newIssuePosition(tx, teams.eng);
      const eng4 = await repo.insert('Issue', {
        id: randomUUID(),
        teamId: teams.eng,
        number,
        title: 'Remove the old billing page',
        statusId: statusNamed('Backlog'),
        sortOrder,
        creatorId: users.me,
        deletedAt: new Date(),
        deletedById: users.me,
      });
      eng4Id = eng4.id;
      const body = markdownToDoc('Superseded by the new page.');
      const commentId = randomUUID();
      await repo.insert('Comment', {
        id: commentId,
        issueId: eng4.id,
        teamId: teams.eng,
        parentCommentId: null,
        userId: users.me,
        actorKind: 'user',
        body,
        version: 1,
        resolvedAt: null,
        resolvedById: null,
      });
      await client.query('INSERT INTO comment_search_text (comment_id, text) VALUES ($1, $2)', [
        commentId,
        docToText(body),
      ]);
      await repo.insert('Reaction', {
        id: reactionId(commentId, users.iris, '👍'),
        issueId: eng4.id,
        teamId: teams.eng,
        commentId,
        userId: users.iris,
        emoji: '👍',
      });
    }
    // PLAN-011 S6: every issue has its IssueContent (version 1, `EMPTY_DOC` here) and its search
    // text, written right after it like `issue.create` does; `issue.updateDescription`'s example
    // edits ENG-2's.
    for (const issueId of [...issueIds, eng4Id]) {
      await repo.insert('IssueContent', {
        id: issueId,
        issueId,
        teamId: teams.eng,
        description: EMPTY_DOC,
        version: 1,
      });
      await client.query(
        'INSERT INTO issue_search_text (issue_id, description_text) VALUES ($1, $2)',
        [issueId, ''],
      );
    }
    // PLAN-013 S3: comments on ENG-1. The repo gives them one `createdAt`, so `comment.list`
    // orders them by id, their creation order.
    const eng1 = issueIds[0];
    if (eng1 === undefined) throw new Error('The seed has no ENG-1');
    for (const [id, userId, parentCommentId, text, resolvedById] of [
      [SEED_COMMENTS.thread, users.me, null, 'Does this happen on **Firefox** too?', null],
      [SEED_COMMENTS.reply, users.iris, SEED_COMMENTS.thread, 'Yes, on 132 and later.', null],
      [
        SEED_COMMENTS.resolvedThread,
        users.iris,
        null,
        'The redirect comes from the proxy.',
        users.me,
      ],
      [SEED_COMMENTS.single, users.me, null, 'Moving this to next week.', null],
    ] as const) {
      const body = markdownToDoc(text);
      await repo.insert('Comment', {
        id,
        issueId: eng1,
        teamId: teams.eng,
        parentCommentId,
        userId,
        actorKind: 'user',
        body,
        version: 1,
        resolvedAt: resolvedById === null ? null : new Date(),
        resolvedById,
      });
      await client.query('INSERT INTO comment_search_text (comment_id, text) VALUES ($1, $2)', [
        id,
        docToText(body),
      ]);
    }
    // PLAN-013 S4: Iris's 👍 on the first thread and her 🎉 on ENG-1 itself, so the
    // `reaction.set` examples join an existing chip and add a new one.
    for (const [commentId, emoji] of [
      [SEED_COMMENTS.thread, '👍'],
      [null, '🎉'],
    ] as const) {
      await repo.insert('Reaction', {
        id: reactionId(commentId ?? eng1, users.iris, emoji),
        issueId: eng1,
        teamId: teams.eng,
        commentId,
        userId: users.iris,
        emoji,
      });
    }
    // PLAN-014 S4a: the files first (plain SQL, server-only), then the attachments that name them.
    for (const [id, purpose, name, mimeType, issueId, previewOf] of [
      [SEED_FILES.upload, 'attachment', 'redirect-loop.png', 'image/png', null, null],
      [SEED_FILES.attached, 'attachment', 'har-export.json', 'application/json', eng1, null],
      [SEED_FILES.preview, 'preview', 'preview.webp', 'image/webp', null, SEED_FILES.attached],
    ] as const) {
      await client.query(
        `INSERT INTO files (id, storage_key, purpose, name, mime_type, size, uploader_id, issue_id, preview_of)
         VALUES ($1, $2, $3, $4, $5, 1024, $6, $7, $8)`,
        [id, `sha256/00/${id}`, purpose, name, mimeType, users.me, issueId, previewOf],
      );
    }
    await repo.insert('Attachment', {
      id: SEED_ATTACHMENTS.link,
      issueId: eng1,
      teamId: teams.eng,
      kind: 'link',
      title: 'Login flow',
      url: 'https://www.figma.com/file/abc123/Login-flow',
      fileId: null,
      fileName: null,
      mimeType: null,
      size: null,
      imageWidth: null,
      imageHeight: null,
      previewFileId: null,
      creatorId: users.me,
    });
    await repo.insert('Attachment', {
      id: SEED_ATTACHMENTS.file,
      issueId: eng1,
      teamId: teams.eng,
      kind: 'file',
      title: 'har-export.json',
      url: null,
      fileId: SEED_FILES.attached,
      fileName: 'har-export.json',
      mimeType: 'application/json',
      size: 1024,
      imageWidth: null,
      imageHeight: null,
      previewFileId: null,
      creatorId: users.me,
    });
    // PLAN-021 S4: the views the view examples name. The workspace one is `view.get`'s example.
    for (const view of [
      { id: SEED_VIEWS.workspace, name: 'Open bugs', scope: 'workspace', teamId: null },
      { id: SEED_VIEWS.team, name: 'ENG roadmap', scope: 'team', teamId: teams.eng },
      { id: SEED_VIEWS.personal, name: 'My queue', scope: 'personal', teamId: null },
    ] as const) {
      await repo.insert('CustomView', {
        ...view,
        model: 'issue',
        description: '',
        icon: null,
        color: null,
        ownerId: users.me,
        creatorId: users.me,
        filters: { and: [] },
        display: DEFAULT_VIEW_STATE,
        syncGroups: [],
      });
    }
    // PLAN-044 S2: the template `template.get`, `.update` and `.delete`'s examples name.
    await repo.insert('Template', {
      id: SEED_TEMPLATE_ID,
      teamId: teams.eng,
      name: 'Bug report',
      note: 'Use for defects',
      kind: 'issue',
      data: { ...EMPTY_TEMPLATE_DATA, title: 'Bug: ' },
      creatorId: users.me,
    });
    // PLAN-040 S4: a row of the actor's inbox, unread.
    const firstIssue = issueIds[0] ?? '';
    await repo.insert('Notification', {
      id: SEED_NOTIFICATION_ID,
      userId: users.me,
      groupKey: `issue:${firstIssue}`,
      issueId: firstIssue,
      type: 'assigned',
      entries: [
        {
          type: 'assigned',
          actorId: null,
          commentId: null,
          statusId: null,
          outcome: null,
          at: new Date().toISOString(),
        },
      ],
      eventCount: 1,
      lastEventAt: new Date(),
    });
    await repo.flush({});
    // Server-only, so plain SQL. The id is the one `invite.revoke`'s example names.
    await client.query(
      `INSERT INTO invites (id, email, token_hash, role, invited_by_id, expires_at)
       VALUES ($1, 'pending.person@example.com', $2, 'member', $3, now() + interval '7 days')`,
      [SEED_INVITE_ID, randomUUID(), users.me],
    );
    await client.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [
      users.me,
      SEED_PASSWORD_HASH,
    ]);
    await client.query(
      `INSERT INTO sessions (id, user_id, token_hash, user_agent, expires_at)
       VALUES ($1, $2, $3, 'Seed browser', now() + interval '30 days')`,
      [SEED_SESSION_ID, users.me, randomUUID()],
    );
    // PLAN-060 S3b: the actor's own session, and a key of theirs for `apiKey.revoke`'s example.
    // Server-only, so plain SQL. The key's hash is made up and matches no token.
    await client.query(
      `INSERT INTO sessions (id, user_id, token_hash, user_agent, expires_at)
       VALUES ($1, $2, $3, 'Seed current browser', now() + interval '30 days')`,
      [SEED_CURRENT_SESSION_ID, users.me, randomUUID()],
    );
    await client.query(
      `INSERT INTO api_keys (id, user_id, name, prefix, key_hash, permissions, team_ids)
       VALUES ($1, $2, 'Seed key', 'sfc_seed', $3, ARRAY['read'], NULL)`,
      [SEED_API_KEY_ID, users.me, randomUUID()],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  const actor: Actor = {
    ...actorFor({
      id: users.me,
      role: 'admin',
      memberships: [{ teamId: teams.eng, private: false }],
      // ENG is public, as a real actor's `publicTeams` says (SPEC-011 §5.6): comments are in
      // `team:<id>` only (SPEC-013 D12), so without it the actor would see none.
      publicTeams: [teams.eng],
    }),
    sessionId: SEED_CURRENT_SESSION_ID,
  };
  return { actor, users, teams };
}

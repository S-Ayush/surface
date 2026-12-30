// SPEC-041 §4.5: an app from before mentions types over a document that holds one. It showed that
// document empty, so saving what was typed would replace all of it. The server refuses.
import { randomUUID } from 'node:crypto';
import {
  docVersionNeeded,
  DOC_SCHEMA_VERSION,
  OUTDATED_TEXT_MESSAGE,
  type DocNodeJSON,
} from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { createComment, updateComment } from '../src/handlers/comments/core.js';
import { saveDraft, type DraftAccess, type DraftRepo } from '../src/handlers/drafts/core.js';
import { createIssue, updateDescription } from '../src/handlers/issues/core.js';
import { overwriteGuard } from '../src/handlers/overwrite-guard.js';
import { memoryComments } from './support/memory-comments.js';
import { ADA_ID, memoryIssues } from './support/memory-issues.js';

const ANA = '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7b';

const paragraph = (...content: DocNodeJSON[]): DocNodeJSON => ({
  type: 'doc',
  content: [{ type: 'paragraph', content }],
});
const withMention = paragraph(
  { type: 'text', text: 'Ask ' },
  { type: 'mention', attrs: { kind: 'user', id: ANA } },
);
/** What someone types into the empty editor the old app shows. */
const typed = paragraph({ type: 'text', text: 'Hello?' });

const refused = { code: 'CONFLICT', message: OUTDATED_TEXT_MESSAGE };

describe('docVersionNeeded', () => {
  it.each([
    [1, typed],
    [1, null],
    [1, { title: 'mention', description: typed }],
    [2, withMention],
    [2, { text: withMention }],
    [2, { type: 'doc', content: [{ type: 'bulletList', content: [withMention] }] }],
  ])('is %i for %j', (version, stored) => {
    expect(docVersionNeeded(stored)).toBe(version);
  });

  it('knows every node type of the current version', () => {
    expect(DOC_SCHEMA_VERSION).toBe(2);
  });
});

describe('who is refused', () => {
  const guard = (kind: 'user' | 'api' | 'mcp', clientDocVersion?: number) =>
    overwriteGuard({ actor: { kind }, clientDocVersion });

  it('is a session that sends no version or an older one', () => {
    expect(() => {
      guard('user')(withMention);
    }).toThrow(OUTDATED_TEXT_MESSAGE);
    expect(() => {
      guard('user', 1)(withMention);
    }).toThrow(OUTDATED_TEXT_MESSAGE);
  });

  it('is not a current session, a key, MCP, or anyone writing over what they can show', () => {
    expect(() => {
      guard('user', DOC_SCHEMA_VERSION)(withMention);
      guard('user', DOC_SCHEMA_VERSION + 1)(withMention);
      guard('api')(withMention);
      guard('mcp')(withMention);
      guard('user')(typed);
    }).not.toThrow();
  });
});

describe('an old app typing over a document with a mention', () => {
  it('leaves a comment as it was', async () => {
    const m = memoryComments();
    const row = await createComment(m.ctx(), {
      id: randomUUID(),
      issueId: m.issue.id,
      body: { ...withMention },
    });
    const edit = {
      commentId: row.id,
      issueId: row.issueId,
      rootId: row.id,
      baseVersion: 1,
      body: { ...typed },
    };
    await expect(updateComment(m.ctx({}, 1), edit)).rejects.toMatchObject(refused);
    expect(m.comments.get(row.id)?.body).toEqual(withMention);
    await expect(updateComment(m.ctx(), edit)).resolves.toMatchObject({ body: typed });
  });

  it('leaves a description as it was', async () => {
    const world = memoryIssues();
    const issue = await createIssue(world.ctx, {
      id: randomUUID(),
      team: world.eng,
      teamRef: 'ENG',
      title: 'Notes',
      assigneeId: null,
      labelIds: [],
      estimate: null,
      dueDate: null,
      creatorId: ADA_ID,
      description: withMention,
    });
    world.useOldApp();
    await expect(
      updateDescription(world.ctx, { issueId: issue.id, baseVersion: 1, description: typed }),
    ).rejects.toMatchObject(refused);
    expect(world.content.get(issue.id)?.description).toEqual(withMention);
  });

  it('leaves a draft as it was', async () => {
    let stored: unknown = { text: withMention };
    const existing = {
      id: randomUUID(),
      userId: ANA,
      kind: 'comment' as const,
      teamId: null,
      issueId: randomUUID(),
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    const access: DraftAccess = {
      lockOwner: () => Promise.resolve(),
      find: () => Promise.resolve({ ...existing, data: stored }),
      draftsBeyond: () => Promise.resolve([]),
    };
    const repo: DraftRepo = {
      insert: () => Promise.reject(new Error('the draft exists')),
      update: (_model, _id, values) => {
        stored = 'data' in values ? values.data : stored;
        return Promise.reject(new Error('written'));
      },
      purge: () => Promise.resolve(),
    };
    const save = saveDraft(access, repo, ANA, {
      key: { kind: 'comment', issueId: existing.issueId },
      data: { text: { type: 'doc', content: [] } },
      newId: randomUUID(),
      assertOverwrite: overwriteGuard({ actor: { kind: 'user' } }),
    });
    await expect(save).rejects.toMatchObject(refused);
    expect(stored).toEqual({ text: withMention });
  });
});

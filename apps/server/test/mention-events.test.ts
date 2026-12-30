// PLAN-041 S2: `data.mentioned` and the search text of issues and comments (SPEC-041 §4.2, §4.4;
// AC-3, E-2, E-9). The rules run on the in-memory workspaces.
import { randomUUID } from 'node:crypto';
import type { DocNodeJSON } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { createComment, updateComment, type CommentRow } from '../src/handlers/comments/core.js';
import { createIssue, updateDescription } from '../src/handlers/issues/core.js';
import { ADA_ID, memoryIssues } from './support/memory-issues.js';
import { memoryComments } from './support/memory-comments.js';
import type { MemoryMentions } from './support/memory-mentions.js';

const ANA = '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7b';
const BOB = '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7d';
const UNKNOWN = '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7e';
const ISSUE = '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7c';

function people(mentions: MemoryMentions) {
  mentions.people.set(ANA, { displayName: 'ana', active: true });
  mentions.people.set(BOB, { displayName: 'bob', active: false });
}

const doc = (...targets: readonly string[]): DocNodeJSON => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Hi ' },
        ...targets.map((id) => ({
          type: 'mention',
          attrs: { kind: id === ISSUE ? 'issue' : 'user', id },
        })),
      ],
    },
  ],
});

describe('comment events and search text', () => {
  const target = (row: CommentRow) => ({
    commentId: row.id,
    issueId: row.issueId,
    rootId: row.id,
  });

  it('names the newly mentioned people once, and search finds them but no issue', async () => {
    const m = memoryComments();
    people(m.mentions);
    const row = await createComment(m.ctx(), {
      id: randomUUID(),
      issueId: m.issue.id,
      body: { ...doc(ANA, ISSUE, UNKNOWN) },
    });
    expect(m.events.at(-1)?.data).toMatchObject({ mentioned: [ANA] });
    expect(m.searchText.get(row.id)).toBe('Hi @ana');

    await updateComment(m.ctx(), {
      ...target(row),
      baseVersion: 1,
      body: { ...doc(ANA, BOB, ISSUE) },
    });
    expect(m.events.at(-1)?.data).toMatchObject({ mentioned: [BOB] });
  });

  it('keeps a mention of an issue the editor cannot see, and adds no `mentioned` (E-2)', async () => {
    const m = memoryComments();
    people(m.mentions);
    const row = await createComment(m.ctx(), {
      id: randomUUID(),
      issueId: m.issue.id,
      body: { ...doc(ISSUE) },
    });
    expect(m.events.at(-1)?.data).not.toHaveProperty('mentioned');
    const edited = await updateComment(m.ctx(), {
      ...target(row),
      baseVersion: 1,
      body: `edited [Inaccessible issue](surface:issue/${ISSUE})`,
    });
    expect(JSON.stringify(edited.body)).toContain(ISSUE);
  });

  it('turns @handle and an identifier in Markdown into mentions, a JSON body not', async () => {
    const m = memoryComments();
    people(m.mentions);
    m.mentions.issues.set('ENG-42', ISSUE);
    const typed = await createComment(m.ctx(), {
      id: randomUUID(),
      issueId: m.issue.id,
      body: '@ana see ENG-42 and SEC-1',
    });
    expect(m.searchText.get(typed.id)).toBe('@ana see  and SEC-1');
    expect(m.events.at(-1)?.data).toMatchObject({ mentioned: [ANA] });
    const json = await createComment(m.ctx(), {
      id: randomUUID(),
      issueId: m.issue.id,
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '@ana' }] }],
      },
    });
    expect(m.searchText.get(json.id)).toBe('@ana');
    expect(m.events.at(-1)?.data).not.toHaveProperty('mentioned');
  });
});

describe('issue events', () => {
  it('names them on create, and on a description save only the new ones', async () => {
    const m = memoryIssues();
    people(m.mentions);
    const issue = await createIssue(m.ctx, {
      id: randomUUID(),
      team: m.eng,
      teamRef: 'ENG',
      title: 'Fix login',
      assigneeId: null,
      labelIds: [],
      estimate: null,
      dueDate: null,
      creatorId: ADA_ID,
      description: doc(ANA),
    });
    expect(m.events.at(-1)?.data).toMatchObject({ mentioned: [ANA] });
    expect(m.searchText.get(issue.id)).toBe('Hi @ana');
    await updateDescription(m.ctx, {
      issueId: issue.id,
      baseVersion: 1,
      description: doc(ANA, BOB),
    });
    expect(m.events.at(-1)?.data).toMatchObject({ mentioned: [BOB] });
  });
});

// PLAN-044 S2 (SPEC-044 §5, AC-8, E-4): what a template may store, on an in-memory team scope.
import { TEMPLATE_LIMIT, TEMPLATE_MESSAGES } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import {
  createTemplate,
  deleteTemplate,
  templateDocument,
  templateOutput,
  updateTemplate,
  type TemplateChange,
} from '../src/handlers/templates/core.js';
import { ids, templateMemory } from './template-memory.js';

const uuid = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-${String(n).padStart(12, '0')}`;

function make(teamId: string, change: TemplateChange, name = 'Bug', memory = templateMemory()) {
  return createTemplate(memory.access, memory.repo, {
    id: uuid(100 + memory.rows.size),
    teamId,
    name,
    note: '',
    creatorId: ids.ana,
    change,
  });
}

describe('what a template may name', () => {
  it.each([
    ['another team’s status', { statusId: ids.secTodo }, TEMPLATE_MESSAGES.status],
    ['a Triage status', { statusId: ids.engTriage }, TEMPLATE_MESSAGES.status],
    ['another team’s label', { labelIds: [ids.secLabel] }, TEMPLATE_MESSAGES.label],
    [
      'two of an exclusive group',
      { labelIds: [ids.web, ids.platform] },
      TEMPLATE_MESSAGES.exclusive,
    ],
    ['an estimate off the scale', { estimate: 40 }, TEMPLATE_MESSAGES.estimate],
    ['a private project', { projectId: ids.secret }, TEMPLATE_MESSAGES.privateProject],
    ['an archived status', { statusId: ids.oldStatus }, TEMPLATE_MESSAGES.status],
    ['a deleted project', { projectId: ids.gone }, TEMPLATE_MESSAGES.deletedProject],
  ])('refuses %s in a public team', async (_name, change, message) => {
    await expect(make(ids.eng, change)).rejects.toThrow(message);
  });

  it('allows a private team its own private project, and only members as assignee', async () => {
    await expect(make(ids.sec, { projectId: ids.secret })).resolves.toMatchObject({ name: 'Bug' });
    await expect(make(ids.sec, { assigneeId: ids.sam })).resolves.toMatchObject({ name: 'Bug' });
    await expect(make(ids.sec, { assigneeId: ids.ana })).rejects.toThrow(
      TEMPLATE_MESSAGES.assignee,
    );
  });

  it('checks an update only for what it sets', async () => {
    const memory = templateMemory();
    const row = await make(ids.eng, {}, 'Bug', memory);
    memory.rows.set(row.id, { ...row, data: { statusId: ids.secTodo } });
    const update = (change: TemplateChange, name?: string) =>
      updateTemplate(memory.access, memory.repo, {
        id: row.id,
        teamId: ids.eng,
        name,
        change,
      });
    await expect(update({}, 'Defect')).resolves.toMatchObject({ name: 'Defect' });
    await expect(update({ projectId: ids.secret })).rejects.toThrow(
      TEMPLATE_MESSAGES.privateProject,
    );
  });

  it('answers a taken name and the limit in words', async () => {
    const memory = templateMemory();
    await make(ids.eng, {}, 'Bug', memory);
    await expect(make(ids.eng, {}, 'bug', memory)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'ENG already has a template called bug.',
    });
    for (let n = 1; n < TEMPLATE_LIMIT; n++) await make(ids.eng, {}, `T${String(n)}`, memory);
    await expect(make(ids.eng, {}, 'Last', memory)).rejects.toThrow(TEMPLATE_MESSAGES.limit);
  });

  it('deletes for good', async () => {
    const memory = templateMemory();
    const row = await make(ids.eng, {}, 'Bug', memory);
    await deleteTemplate(memory.access, memory.repo, { id: row.id, teamId: ids.eng });
    expect(memory.rows.size).toBe(0);
  });

  it('leaves a project the reader cannot see out of the output', async () => {
    const row = await make(ids.sec, { projectId: ids.secret });
    expect(templateOutput(row, new Set()).data.projectId).toBeNull();
    expect(templateOutput(row, new Set([ids.secret])).data.projectId).toBe(ids.secret);
  });

  it('refuses a file in the description and reads an empty one as none', () => {
    expect(templateDocument('   ')).toBeNull();
    expect(() => templateDocument(`![x](/files/${uuid(5)})`)).toThrow(TEMPLATE_MESSAGES.files);
  });
});

describe('mentions in a template’s description (SPEC-041 §4.5)', () => {
  const mention = (kind: string, id: string) => ({
    description: templateDocument({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { kind, id } }] }],
    }),
  });

  it.each([
    ['a private team’s issue', 'issue', ids.secIssue],
    ['a private project', 'project', ids.secret],
    ['an id nobody knows', 'issue', uuid(999)],
  ])('refuses %s in a public team, all with one answer', async (_name, kind, id) => {
    await expect(make(ids.eng, mention(kind, id))).rejects.toThrow(TEMPLATE_MESSAGES.mention);
  });

  it('allows what the whole team can see', async () => {
    await expect(make(ids.eng, mention('issue', ids.engIssue))).resolves.toBeDefined();
    await expect(make(ids.sec, mention('issue', ids.secIssue))).resolves.toBeDefined();
    await expect(make(ids.sec, mention('project', ids.secret))).resolves.toBeDefined();
    await expect(make(ids.eng, mention('user', ids.sam))).resolves.toBeDefined();
  });

  it('asks the overwrite guard only when the description is written', async () => {
    const memory = templateMemory();
    const row = await make(ids.eng, {}, 'Bug', memory);
    const update = (change: TemplateChange) =>
      updateTemplate(memory.access, memory.repo, {
        id: row.id,
        teamId: ids.eng,
        change,
        assertOverwrite: () => {
          throw new Error('outdated');
        },
      });
    await expect(update({ priority: 1 })).resolves.toBeDefined();
    await expect(update({ description: null })).rejects.toThrow('outdated');
  });
});

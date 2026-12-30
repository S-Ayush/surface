// SPEC-044 §3.1, §4: applying, switching and linking a template.
import { EMPTY_TEMPLATE_DATA, type TemplateData } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { freshState, type ComposerWorld } from '../src/features/issues/composer-model.js';
import { prefillSession } from '../src/features/issues/prefill.js';
import type { TemplateItem } from '../src/features/templates/model.js';
import { applyTemplate, removeTemplate } from '../src/features/templates/use/apply.js';

const template = (id: string, data: Partial<TemplateData>): TemplateItem => ({
  id,
  teamId: 'team',
  name: id === 'bug' ? 'Bug report' : 'Chore',
  note: '',
  data: { ...EMPTY_TEMPLATE_DATA, ...data },
});

const bug = template('bug', { title: 'Bug: ', priority: 2, labelIds: ['gone', 'label'] });
const chore = template('chore', { title: 'Chore: ', priority: 4 });

const world: ComposerWorld = {
  me: 'me',
  teams: [
    {
      id: 'team',
      key: 'ENG',
      name: 'Engineering',
      private: false,
      defaultStatusId: 'todo',
      estimate: { scale: 'none', extended: false, allowZero: false },
    },
  ],
  memberTeamIds: ['team'],
  members: {},
  statuses: [],
  labels: [
    {
      id: 'label',
      teamId: 'team',
      name: 'Bug',
      archived: false,
      isGroup: false,
      parentId: null,
      exclusive: false,
      color: 'red',
    },
  ],
  users: [],
  templates: [bug, chore],
  homeTeamId: null,
};

describe('applying a template', () => {
  it('keeps what the person typed and names what no longer exists', () => {
    const typed = { ...freshState(world, 'team'), title: 'Login fails' };
    const applied = applyTemplate(world, typed, bug, new Set(['title']));
    expect(applied?.state).toMatchObject({
      title: 'Login fails',
      priority: 2,
      labelIds: ['label'],
    });
    expect(applied?.note).toContain('a deleted label');
  });

  it('switching takes out the first template’s untouched values', () => {
    const first = applyTemplate(world, freshState(world, 'team'), bug, new Set());
    if (first === undefined) throw new Error('not applied');
    const second = applyTemplate(world, first.state, chore, new Set(), first.template);
    expect(second?.state).toMatchObject({ title: 'Chore: ', priority: 4, labelIds: [] });
  });

  it('removing leaves what was changed since', () => {
    const first = applyTemplate(world, freshState(world, 'team'), bug, new Set());
    if (first === undefined) throw new Error('not applied');
    const edited = { ...first.state, title: 'Bug: login' };
    expect(removeTemplate(edited, first.template)).toMatchObject({
      title: 'Bug: login',
      priority: 0,
      labelIds: [],
    });
  });
});

describe('a link with template=', () => {
  it('fills from the template by name, and the link’s values win', () => {
    const session = prefillSession(world, 'team', {
      search: '?template=bug%20report&title=Mine',
      teamKey: 'ENG',
    });
    expect(session?.state).toMatchObject({ title: 'Mine', priority: 2 });
    expect(session?.template?.id).toBe('bug');
  });

  it('notes a template that isn’t there', () => {
    const session = prefillSession(world, 'team', { search: '?template=nope', teamKey: 'ENG' });
    expect(session?.note).toBe('Not applied from the link: template.');
  });
});

/**
 * @vitest-environment jsdom
 */
// PLAN-044 S4 (SPEC-044 §3.1): templates in the composer as the shell mounts it. Applying after
// typing (AC-3), switching and removing (AC-4), a team change (AC-5), a `template=` link (AC-6),
// values that are gone (AC-7), a template picked outside the composer (E-6), closing with and
// without changes, and drafts.
import { overlayManager } from '@surface/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prefillRequest } from '../src/features/issues/prefill.js';
import { templateRequest } from '../src/features/templates/use/request.js';
import { REPLACE_FOR_LINK } from '../src/features/issues/IssuesHost.js';
import {
  buttonNamed,
  ComposerApp,
  DES,
  dialogNamed,
  draftRow,
  ENG,
  LABEL_BUG,
  LABEL_FRONTEND,
  mountComposer,
  titleInput,
  type ComposerAppOptions,
  type Mounted,
} from './composer-harness.js';
import { inAct, keydown, setValue } from './issue-fixtures.js';
import { templateRow } from './template-fixtures.js';

vi.mock('../src/features/comments/editor-host.js', () => import('./comment-editor-fake.js'));

const BUG = templateRow(1, 'Bug report', { title: 'Bug: ', priority: 2, labelIds: [LABEL_BUG] });
const CHORE = templateRow(2, 'Chore', { title: 'Chore: ', priority: 4 });
const STALE = templateRow(3, 'Stale', {
  title: 'Old',
  labelIds: ['0192f0c1-7e5a-7b3c-9d4e-000000000999'],
  statusId: '0192f0c1-7e5a-7b3c-9d4e-000000000998',
});
const POSTER = templateRow(4, 'Poster', { title: 'Poster: ', priority: 3 }, { teamId: DES });

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.unmount();
  mounted = undefined;
  localStorage.clear();
  overlayManager.clear();
  document.body.innerHTML = '';
});

async function open(
  options: ComposerAppOptions = {},
  path = '/team/ENG/issues',
): Promise<ComposerApp> {
  const app = new ComposerApp({ templates: [BUG, CHORE, STALE, POSTER], ...options });
  mounted = await mountComposer(app, path);
  const m = mounted;
  if (!path.includes('/new')) {
    await inAct(() => {
      m.commands().run('issue:create');
    });
  } else await inAct(() => undefined);
  return app;
}

const composer = () => dialogNamed('New issue');
const note = () => composer()?.querySelector('[role="status"]')?.textContent;
const pillText = (name: string) =>
  [...(composer()?.querySelectorAll('button') ?? [])]
    .map((b) => b.textContent ?? '')
    .find((t) => t.startsWith(name));
const click = (element: Element) =>
  inAct(() => {
    (element as HTMLElement).click();
  });

async function pick(pill: string, label: string): Promise<void> {
  const button = [...(composer()?.querySelectorAll('button') ?? [])].find((b) =>
    b.textContent?.startsWith(pill),
  );
  if (button === undefined) throw new Error(`no ${pill} pill`);
  await click(button);
  const option = [...document.querySelectorAll('[role="option"]')].find((o) =>
    o.textContent?.includes(label),
  );
  if (option === undefined) throw new Error(`no option ${label}`);
  await click(option);
}

const createMore = async () => {
  const more = composer()?.querySelector('[role="switch"]');
  if (!more) throw new Error('no switch');
  await click(more);
};

describe('applying a template', () => {
  it('fills the empty fields and keeps what was typed (AC-3)', async () => {
    const app = await open();
    await setValue(titleInput(), 'Login fails');
    await pick('Template', 'Bug report');
    expect(titleInput().value).toBe('Login fails');
    await click(buttonNamed('Create issue'));
    expect(app.dispatched[0]?.input).toMatchObject({
      title: 'Login fails',
      priority: 2,
      labels: [LABEL_BUG],
    });
  });

  it('switching takes out the first one’s untouched values and keeps edited ones (AC-4)', async () => {
    await open();
    await pick('Template', 'Bug report');
    expect(titleInput().value).toBe('Bug: ');
    await pick('Priority', 'Urgent');
    await pick('Template', 'Chore');
    expect(titleInput().value).toBe('Chore: ');
    expect(pillText('Priority')).toContain('Urgent');
    expect(pillText('Labels')).not.toContain('Bug');
    await pick('Template', 'No template');
    expect(titleInput().value).toBe('');
    expect(pillText('Priority')).toContain('Urgent');
  });

  it('a team change takes out what the template put in, workspace labels too (AC-5)', async () => {
    // A team label beside a workspace label: the team change drops one, the template both.
    const both = templateRow(5, 'Both', { priority: 2, labelIds: [LABEL_FRONTEND, LABEL_BUG] });
    await open({ templates: [both] });
    await pick('Template', 'Both');
    await setValue(titleInput(), 'Mine');
    await pick('Team', 'Design');
    expect(titleInput().value).toBe('Mine');
    expect(pillText('Priority')).not.toContain('High');
    expect(pillText('Labels')).not.toContain('Bug');
    expect(pillText('Template')).toBeUndefined();
  });

  it('names the values that are gone (AC-7)', async () => {
    await open();
    await pick('Template', 'Stale');
    expect(titleInput().value).toBe('Old');
    expect(note()).toContain('a deleted label');
    expect(note()).toContain('a deleted status');
  });

  it('“Create more” fills the next issue from the same template and keeps the note', async () => {
    const app = await open();
    await pick('Template', 'Stale');
    await createMore();
    await click(buttonNamed('Create issue'));
    expect(app.ops()).toEqual(['issue.create']);
    expect(titleInput().value).toBe('Old');
    expect(pillText('Template')).toContain('Stale');
    expect(note()).toContain('a deleted label');
  });
});

describe('a template picked outside the composer', () => {
  const request = (templateId: string) =>
    inAct(() => {
      templateRequest.set(templateId);
    });

  it('opens a filled composer, and closing it untouched asks nothing', async () => {
    const app = new ComposerApp({ templates: [BUG] });
    mounted = await mountComposer(app, '/team/ENG/issues');
    await request(BUG.id);
    expect(titleInput().value).toBe('Bug: ');
    await keydown(titleInput(), 'Escape');
    expect(composer()).toBeUndefined();
    expect(dialogNamed('Save as draft?')).toBeUndefined();
    expect(app.ops()).toEqual([]);
  });

  it('switches the open composer to the template’s team and keeps what was typed (E-6)', async () => {
    await open();
    await setValue(titleInput(), 'Typed');
    await request(POSTER.id);
    expect(pillText('Team')).toContain('DES');
    expect(titleInput().value).toBe('Typed');
    expect(pillText('Priority')).toContain('Medium');
    expect(pillText('Template')).toContain('Poster');
  });
});

describe('a link with template=', () => {
  it('fills from the template by name, and the link’s values win (AC-6)', async () => {
    await open({}, '/team/ENG/new?template=Bug+report&title=From+link');
    expect(titleInput().value).toBe('From link');
    expect(pillText('Priority')).toContain('High');
    expect(pillText('Template')).toContain('Bug report');
  });

  it('by id takes the template’s team (AC-6)', async () => {
    await open({}, `/new?template=${POSTER.id}`);
    expect(pillText('Team')).toContain('DES');
    expect(titleInput().value).toBe('Poster: ');
  });

  it('keeps the template when the link replaces an open composer', async () => {
    await open();
    await setValue(titleInput(), 'Typed');
    await inAct(() => {
      prefillRequest.set({ search: '?template=Bug+report', teamKey: 'ENG' });
    });
    await click(buttonNamed('Replace', dialogNamed(REPLACE_FOR_LINK)));
    expect(pillText('Template')).toContain('Bug report');
  });
});

describe('closing and drafts', () => {
  it('asks once something was written, and the draft holds the filled values only', async () => {
    const app = await open();
    await pick('Template', 'Bug report');
    await setValue(titleInput(), 'Bug: login');
    await keydown(titleInput(), 'Escape');
    await click(buttonNamed('Save', dialogNamed('Save as draft?')));
    expect(app.ops()).toEqual(['draft.save']);
    const saved = JSON.stringify(app.dispatched[0]?.input);
    expect(saved).toContain('Bug: login');
    expect(saved).toContain(LABEL_BUG);
    expect(saved).not.toContain(BUG.id);
  });

  it('a restored draft keeps its values when a template is picked', async () => {
    await open({ drafts: [draftRow({ teamId: ENG, data: { title: 'Kept', priority: 1 } })] });
    await pick('Template', 'Bug report');
    expect(titleInput().value).toBe('Kept');
    expect(pillText('Priority')).toContain('Urgent');
  });

  it('Discard on a restored draft forgets the template too', async () => {
    await open({ drafts: [draftRow({ teamId: ENG, data: { title: 'Kept' } })] });
    await pick('Template', 'Bug report');
    await click(buttonNamed('Discard'));
    expect(titleInput().value).toBe('');
    expect(pillText('Template')).not.toContain('Bug report');
  });
});
